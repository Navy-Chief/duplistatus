import { getGatewayProfile, getGatewayProfileId } from '@/lib/duplicati-gateway-profile';
import { gatewayRequest, isGatewayInventory } from '@/lib/duplicati-gateway-client';
import type { DuplicatiRequestResponse } from '@/lib/duplicati-client';
import { db, dbOps, parseDurationToSeconds } from '@/lib/db';
import { dbUtils, getConfigBackupSettings, getServerInfoById, clearRequestCache, promoteProvisionalServerId } from '@/lib/db-utils';
import { extractAvailableBackups } from '@/lib/utils';
import { v4 as uuidv4 } from 'uuid';
import { defaultAPIConfig, defaultBackupNotificationConfig } from '@/lib/default-config';
import {
  createDuplicatiConnection,
  loginToDuplicati,
  makeDuplicatiRequest,
} from '@/lib/duplicati-client';
import { isDuplicatiProtocol, parseDuplicatiServerUrl, type DuplicatiProtocol } from '@/lib/duplicati-transport';
import { setConfiguration } from '@/lib/db-utils';
import { migrateBackupSettings } from '@/lib/migration-utils';
import { encryptData, getServerPassword } from '@/lib/secrets';
import { serverAllowed, type ServerAccess } from '@/lib/server-access';
import { acquireGatewayCollectionLease, type CollectionLease } from '@/lib/collection-lease';
import { AuditLogger } from '@/lib/audit-logger';
import { getUniqueServerName } from '@/lib/server-name';
import {
  createProvisionalServerId,
  DUPLICATI_SERVERSETTINGS_ENDPOINT,
  isProvisionalServerId,
  matchExistingServerId,
  resolveDuplicatiMachineId,
  resolveDuplicatiServerNames,
  type MatchableServerRecord,
} from '@/lib/duplicati-identity';

// Type definitions for API responses
interface SystemInfoOption {
  Name: string;
  DefaultValue: string;
}

interface SystemInfo {
  MachineName: string;
  Options?: SystemInfoOption[];
  ServerOnlyOptions?: SystemInfoOption[];
  CompressionModules?: unknown[];
  EncryptionModules?: unknown[];
  BackendModules?: unknown[];
  GenericModules?: unknown[];
  WebModules?: unknown[];
  ConnectionModules?: unknown[];
  SecretProviderModules?: unknown[];
  ServerModules?: unknown[];
  LogLevels?: unknown[];
  SupportedLocales?: unknown[];
}

interface BackupInfo {
  Backup: {
    ID: string;
    Name: string;
    TargetURL?: string;
  };
  Schedule?: {
    ID: number;
    Tags: string[];
    Time: string;
    Repeat: string;
    LastRun: string;
    Rule: string; // Changed from object to string
    AllowedDays: string[];
  };
}

interface LogEntry {
  Message: string;
}

interface CollectedBackupLog {
  backupId: string;
  backupName: string | undefined;
  messages: unknown[];
}

function sanitizeBackupsForDownload(backups: BackupInfo[]): BackupInfo[] {
  if (!Array.isArray(backups)) {
    return [];
  }

  return backups.map((backup) => ({
    ...backup,
    Backup: {
      ...backup.Backup,
      TargetURL: backup.Backup.TargetURL
        ? `${backup.Backup.TargetURL.split(':')[0]}:***--REDACTED--***`
        : backup.Backup.TargetURL
    }
  }));
}

function filterSystemInfoForDownload(systemInfo: SystemInfo): SystemInfo {
  const filteredSystemInfo: SystemInfo = {
    ...systemInfo
  };

  delete filteredSystemInfo.CompressionModules;
  delete filteredSystemInfo.EncryptionModules;
  delete filteredSystemInfo.BackendModules;
  delete filteredSystemInfo.GenericModules;
  delete filteredSystemInfo.WebModules;
  delete filteredSystemInfo.ConnectionModules;
  delete filteredSystemInfo.SecretProviderModules;
  delete filteredSystemInfo.ServerModules;
  delete filteredSystemInfo.LogLevels;
  delete filteredSystemInfo.SupportedLocales;

  return filteredSystemInfo;
}

function parseLogMessageForDownload(log: unknown): unknown {
  if (!log || typeof log !== 'object') {
    return { Message: log };
  }

  const entry = log as Record<string, unknown>;
  if (typeof entry.Message !== 'string') {
    return entry;
  }

  try {
    return {
      ...entry,
      Message: JSON.parse(entry.Message)
    };
  } catch {
    return entry;
  }
}

function toCollectedLogMessages(rawLogs: unknown): unknown[] {
  const logEntries = Array.isArray(rawLogs) ? rawLogs : [rawLogs];
  return logEntries.map(parseLogMessageForDownload);
}

function buildCollectedJsonDownload(params: {
  systemInfo?: SystemInfo;
  backups?: BackupInfo[];
  backupLogs: CollectedBackupLog[];
  collectionError?: string;
}): string {
  const payload: Record<string, unknown> = {
    system_info: params.systemInfo ? filterSystemInfoForDownload(params.systemInfo) : null,
    backups: params.backups ? sanitizeBackupsForDownload(params.backups) : [],
    backup_logs: params.backupLogs
  };

  if (params.collectionError) {
    payload.collection_error = params.collectionError;
  }

  return JSON.stringify(payload, null, 2);
}

function hasReceivedCollectData(
  systemInfo: SystemInfo | undefined,
  backups: BackupInfo[] | undefined,
  backupLogs: CollectedBackupLog[]
): boolean {
  return systemInfo !== undefined || backups !== undefined || backupLogs.length > 0;
}

// Helper function to extract AllowedWeekDays from Rule string
function extractAllowedWeekDaysFromRule(ruleString: string): string {
  if (!ruleString) {
    return '';
  }

  // Parse format: "AllowedWeekDays=Monday,Tuesday,Wednesday,Thursday,Friday,Saturday,Sunday"
  const match = ruleString.match(/AllowedWeekDays=([^,]+(?:,[^,]+)*)/);
  return match ? match[1] : '';
}

// Helper function to parse AllowedWeekDays string to number array
function parseAllowedWeekDays(allowedWeekDaysString: string): number[] {
  if (!allowedWeekDaysString) {
    return [0, 1, 2, 3, 4, 5, 6]; // Default to all days
  }

  // Map day names to numbers (0=Sunday, 1=Monday, etc.)
  const dayMap: Record<string, number> = {
    'Sunday': 0, 'sun': 0,
    'Monday': 1, 'mon': 1,
    'Tuesday': 2, 'tue': 2,
    'Wednesday': 3, 'wed': 3,
    'Thursday': 4, 'thu': 4,
    'Friday': 5, 'fri': 5,
    'Saturday': 6, 'sat': 6
  };

  // Parse the string format: "Monday,Tuesday,Wednesday,Thursday,Friday,Saturday,Sunday"
  const days = allowedWeekDaysString.split(',').map(day => day.trim());
  const dayNumbers = days.map(day => dayMap[day]).filter(num => num !== undefined);

  // If no valid days found, return all days
  return dayNumbers.length > 0 ? dayNumbers : [0, 1, 2, 3, 4, 5, 6];
}


// Merge schedule fields with current stored settings inside a write transaction.
// This preserves other jobs and settings when the web and cron processes collect concurrently.
function updateBackupSettingsWithSchedule(
  serverId: string,
  backupName: string,
  repeatInterval: string,
  allowedWeekDays: number[],
  scheduleTime?: string,
  lastRunTime?: string,
): void {
  const backupKey = `${serverId}:${backupName}`;
  db.transaction(() => {
    const row = db.prepare('SELECT value FROM configurations WHERE key = ?').get('backup_settings') as { value: string } | undefined;
    const settings = row?.value ? migrateBackupSettings(JSON.parse(row.value)) : {};
    const current = settings[backupKey] ?? { ...defaultBackupNotificationConfig };
    settings[backupKey] = {
      ...current,
      expectedInterval: repeatInterval,
      allowedWeekDays,
      ...(scheduleTime ? { time: scheduleTime } : {}),
      ...(lastRunTime ? { lastBackupDate: lastRunTime } : {}),
    };
    setConfiguration('backup_settings', JSON.stringify(settings));
  }).immediate();
}

export interface BackupCollectionContext {
  access: ServerAccess;
  userId: string | null;
  username: string | null;
  ipAddress?: string;
  userAgent?: string;
  automatic: boolean;
}

interface CollectionRequestBody {
  hostname?: string;
  protocol?: string;
  port?: number;
  password?: string;
  serverId?: string;
  downloadJson?: boolean;
}

// Both the authenticated web route and the internal cron task use this operation.
// The automatic path is restricted to a registered, deployment-bound gateway.
export async function collectBackupLogs(
  readBody: () => Promise<CollectionRequestBody>,
  context: BackupCollectionContext,
): Promise<Response> {
  let lease: CollectionLease | null = null;
  // Store server info for error logging
  let providedServerId: string | undefined;
  let serverNameForError: string | undefined;
  let downloadJson = false;
  let receivedSystemInfo: SystemInfo | undefined;
  let receivedBackups: BackupInfo[] | undefined;
  const collectedJsonData: CollectedBackupLog[] = [];

  const buildDownloadPayload = (collectionError?: string): string | undefined => {
    if (!downloadJson) {
      return undefined;
    }
    if (!hasReceivedCollectData(receivedSystemInfo, receivedBackups, collectedJsonData)) {
      return undefined;
    }
    return buildCollectedJsonDownload({
      systemInfo: receivedSystemInfo,
      backups: receivedBackups,
      backupLogs: collectedJsonData,
      collectionError
    });
  };

  try {
    const requestBody = await readBody();
    const {
      hostname,
      protocol,
      port = defaultAPIConfig.duplicatiPort,
      password,
      serverId,
      downloadJson: downloadJsonRequested = false
    } = requestBody;
    downloadJson = Boolean(downloadJsonRequested);

    providedServerId = serverId;
    const access = context.access;
    if (serverId && !serverAllowed(access, serverId)) {
      return Response.json({ error: 'Server not found' }, { status: 404 });
    }

    const gateway = typeof serverId === 'string' ? await getGatewayProfile(serverId) : null;
    if (context.automatic && (!gateway || !serverId || hostname !== undefined ||
        password !== undefined || protocol !== undefined || requestBody.port !== undefined)) {
      return Response.json({ error: 'Automatic collection requires a registered gateway profile' }, { status: 409 });
    }
    let detectedServerName: string | undefined;
    let effectiveServerId: string | undefined;
    let importError: string | undefined;
    let serverAlias = '';
    let readDuplicati: (path: string) => Promise<DuplicatiRequestResponse>;
    const apiBackupsEndpoint = '/api/v1/backups';
    const apiLogBaseEndpoint = '/api/v1/backup';
    if (gateway) {
      if (hostname !== undefined || password !== undefined || protocol !== undefined || requestBody.port !== undefined) {
        return Response.json({ error: 'Gateway connections use the configured server profile only.' }, { status: 400 });
      }
      const server = getServerInfoById(gateway.serverId);
      if (!server) return Response.json({ error: 'Server not found' }, { status: 404 });
      lease = await acquireGatewayCollectionLease(gateway.serverId);
      if (!lease) {
        return Response.json({ error: 'Collection already in progress for this server', errorCode: 'COLLECTION_IN_PROGRESS' }, { status: 409 });
      }
      effectiveServerId = gateway.serverId;
      detectedServerName = server.name;
      serverNameForError = server.name;
      serverAlias = server.alias || '';
      readDuplicati = path => gatewayRequest(gateway, path);
      const infoResponse = await readDuplicati('/api/v1/systeminfo');
      if (infoResponse.ok) {
        const systemInfo = await infoResponse.json() as SystemInfo;
        const metadata = await readDuplicati(DUPLICATI_SERVERSETTINGS_ENDPOINT);
        const settings = metadata.ok ? await metadata.json() : undefined;
        const detectedId = await resolveDuplicatiMachineId(systemInfo, async () => settings);
        if (detectedId && detectedId !== gateway.serverId) {
          throw new Error('Gateway server identity does not match the registered server.');
        }
        receivedSystemInfo = systemInfo;
      } else if (infoResponse.status !== 403) {
        throw new Error('Gateway system information request failed.');
      }

    } else {
      if (protocol !== undefined && !isDuplicatiProtocol(protocol)) {
        return Response.json({ error: 'Protocol must be http or https' }, { status: 400 });
      }
      let finalProtocol: DuplicatiProtocol = protocol ?? 'https';
      let finalHostname: string;
      let finalPort: number;
      let finalPassword: string;

      // Handle three types of calls: hostname/port, serverID only, or serverID with updates
      if (serverId) {
        // Get server information from database
        const serverInfo = getServerInfoById(serverId);
        if (!serverInfo) {
          return Response.json(
            { error: 'Server not found' },
            { status: 404 }
          );
        }

        const storedEndpoint = parseDuplicatiServerUrl(serverInfo.server_url);
        finalProtocol = protocol ?? storedEndpoint?.protocol ?? 'https';

        // Check if hostname and password are provided (update case)
        if (hostname && password) {
          // Update case: use provided hostname/port/password and update database
          finalHostname = hostname;
          finalPort = port;
          finalPassword = password;

          // Note: We'll update the server after getting the machine-id from the connection
        } else {
          // ServerID only case: get password from database
          try {
            const serverPassword = getServerPassword(serverId);
            if (!serverPassword) {
              return Response.json(
                {
                  error: `No password stored for this server. Please provide hostname and password to update server credentials, or set the password in Settings.`,
                  serverInfo: serverInfo
                },
                { status: 404 }
              );
            }
            finalPassword = serverPassword;
          } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);

            // Check if this is a master key error
            if (errorMessage.includes('MASTER_KEY_INVALID')) {
              return Response.json(
                {
                  error: 'The master key is no longer valid. All encrypted passwords and settings must be reconfigured.',
                  masterKeyInvalid: true
                },
                { status: 400 }
              );
            }

            return Response.json(
              { error: 'Failed to retrieve server password' },
              { status: 500 }
            );
          }

          if (!storedEndpoint) {
            return Response.json(
              { error: 'Invalid server URL format' },
              { status: 400 }
            );
          }
          finalHostname = storedEndpoint.hostname;
          finalPort = storedEndpoint.port;
        }
      } else {
        // Use provided hostname/port/password (no serverID)
        if (!hostname) {
          return Response.json(
            { error: 'Hostname is required when providedServerId is not provided' },
            { status: 400 }
          );
        }

        if (!password) {
          return Response.json(
            { error: 'Password is required when providedServerId is not provided' },
            { status: 400 }
          );
        }

        finalHostname = hostname;
        finalPort = port;
        finalPassword = password;
      }

      // Step 1: Use only the configured origin and protocol.
      const connection = createDuplicatiConnection(finalHostname, finalPort, finalProtocol);
      const { baseUrl, requestOptions } = connection;

      const apiSysteminfoEndpoint = '/api/v1/systeminfo';


      // Step 2: Authenticate once using the configured transport.
      const authToken = await loginToDuplicati(connection, finalPassword);
      readDuplicati = path => makeDuplicatiRequest(baseUrl + path, {
        ...requestOptions, headers: { ...requestOptions.headers, Authorization: 'Bearer ' + authToken }
      });

      // Step 2: Get system info
      let systemInfoResponse;
      try {
        systemInfoResponse = await makeDuplicatiRequest(`${baseUrl}${apiSysteminfoEndpoint}`, {
          ...requestOptions,
          headers: {
            ...requestOptions.headers,
            'Authorization': `Bearer ${authToken}`
          }
        });
      } catch (error) {
        console.error('Error during system info request:', error instanceof Error ? error.message : String(error));
        throw new Error(`System info request failed: ${String(error)}`);
      }

      if (!systemInfoResponse.ok) {
        throw new Error(`Failed to get system info: ${systemInfoResponse.statusText}`);
      }

      const systemInfo: SystemInfo = await systemInfoResponse.json() as SystemInfo;
      receivedSystemInfo = systemInfo;

      let serverSettings: unknown;
      try {
        const settingsResponse = await makeDuplicatiRequest(`${baseUrl}${DUPLICATI_SERVERSETTINGS_ENDPOINT}`, {
          ...requestOptions,
          headers: {
            ...requestOptions.headers,
            'Authorization': `Bearer ${authToken}`
          }
        });
        if (settingsResponse.ok) {
          serverSettings = await settingsResponse.json();
        }
      } catch (error) {
        console.error(
          'Failed to read Duplicati server settings:',
          error instanceof Error ? error.message : String(error)
        );
      }

      const detectedServerNames = resolveDuplicatiServerNames(systemInfo, serverSettings);
      detectedServerName = detectedServerNames[0];

      // Store server name for error logging
      serverNameForError = detectedServerName;


      if (!detectedServerName) {
        console.error('MachineName is missing from system info');
        console.error('System info structure:', Object.keys(systemInfo));
        importError = 'MachineName is missing from system info';
      }

      // Duplicati 2.4+ lists machine-id in Options with an empty DefaultValue, and
      // `/api/v1/serversettings` only includes `--machine-id` when explicitly set.
      const detectedServerId = importError
        ? undefined
        : await resolveDuplicatiMachineId(systemInfo, async () => serverSettings);

      // Resolve the effective server id by matching existing servers (by machine-id,
      // MachineName, explicit selection, or provisional URL). When no match exists
      // and Duplicati does not expose a machine-id, assign a provisional `pending-*`
      // id that POST /api/upload promotes once the first backup report arrives.

      let allServers: MatchableServerRecord[] = [];
      if (!importError && detectedServerName) {
        allServers = dbOps.getAllServers.all() as MatchableServerRecord[];
        const matchedServerId = matchExistingServerId({
          allServers,
          detectedServerId,
          detectedServerNames,
          providedServerId,
          baseUrl,
        });

        if (matchedServerId && !serverAllowed(access, matchedServerId)) {
          const existingHidden = getServerInfoById(matchedServerId);
          if (existingHidden) {
            return Response.json({ error: 'Server not found' }, { status: 404 });
          }
        }

        if (
          matchedServerId &&
          isProvisionalServerId(matchedServerId) &&
          detectedServerId &&
          !allServers.some((server) => server.id === detectedServerId)
        ) {
          promoteProvisionalServerId({
            provisionalServerId: matchedServerId,
            realServerId: detectedServerId,
            reportedName: detectedServerName,
          });
          effectiveServerId = detectedServerId;
        } else {
          effectiveServerId = matchedServerId ?? detectedServerId ?? createProvisionalServerId();
        }
      }

      // When the user asked to download collected JSON, keep fetching even if
      // identity checks fail so the received payload can still be saved.
      if (importError && !downloadJson) {
        throw new Error(importError);
      }


      if (effectiveServerId && detectedServerName) {
        // Check if server already exists
        const existingServer = dbOps.getServerById.get(effectiveServerId) as { id: string; name: string; server_url: string; alias: string; note: string; created_at: string } | undefined;

        if (existingServer && !serverAllowed(access, effectiveServerId)) {
          return Response.json({ error: 'Server not found' }, { status: 404 });
        }

        if (await getGatewayProfileId(effectiveServerId)) {
          return Response.json({ error: 'Use the configured gateway authentication for this server.' }, { status: 400 });
        }
        if (existingServer) {
          // Server exists - update server_url and password, preserve name, alias and
          // note. The Duplicati MachineName can be the OS hostname (for example a
          // Docker container id), so the last known name is kept; uploads carry the
          // configured --machine-name and are the ones allowed to rename the server.
          dbOps.upsertServer.run({
            id: effectiveServerId,
            name: existingServer.name,
            server_url: baseUrl,
            server_password: encryptData(finalPassword),
            alias: existingServer.alias,  // Preserve existing alias
            note: existingServer.note     // Preserve existing note
          });
        } else {
          // Server doesn't exist - create new server with empty alias and note.
          // Keep servers.name unique when another server already reports the same
          // name (see src/lib/server-name.ts).
          const otherNames = allServers
            .filter((server) => server.id !== effectiveServerId)
            .map((server) => server.name);
          dbOps.upsertServer.run({
            id: effectiveServerId,
            name: getUniqueServerName(detectedServerName, otherNames),
            server_url: baseUrl,
            server_password: encryptData(finalPassword),
            alias: '',
            note: ''
          });

          // Log audit event for server creation
          const ipAddress = context.ipAddress;
          const userAgent = context.userAgent;
          await AuditLogger.logServerOperation(
            'server_added',
            context.userId,
            context.username,
            effectiveServerId,
            {
              serverName: detectedServerName,
              serverUrl: baseUrl,
            },
            ipAddress,
            userAgent
          );
        }

        // Get the server information including alias from database
        const serverInfo = dbOps.getServerById.get(effectiveServerId) as { id: string; name: string; server_url: string; alias: string; note: string; created_at: string } | undefined;
        serverAlias = serverInfo?.alias || '';

        // Ensure backup settings are complete for all servers and backups
        // This will add default settings for any missing server-backup combinations
        // Ensure backup settings are complete (now handled automatically by getConfigBackupSettings)
        await getConfigBackupSettings();
      }

    }

    // Step 3: Get list of backups
    let backupsResponse;
    try {
      backupsResponse = await readDuplicati(apiBackupsEndpoint);
    } catch (error) {
      console.error('Error during backups list request:', error instanceof Error ? error.message : String(error));
      throw new Error(`Backups list request failed: ${String(error)}`);
    }

    if (!backupsResponse.ok) {
      console.error('Failed to get backups list:', backupsResponse.statusText);
      throw new Error(`Failed to get backups list: ${backupsResponse.statusText}`);
    }

    const inventory = await backupsResponse.json();
    if (gateway && !isGatewayInventory(inventory)) throw new Error('Invalid Duplicati gateway inventory response.');
    const backups = inventory as BackupInfo[];
    receivedBackups = backups;
    const backupIds = backups.map((b) => b.Backup.ID);

    if (!backupIds.length) {
      if (importError) {
        throw new Error(importError);
      }
      const emptyResponse: Record<string, unknown> = {
        success: true,
        message: 'No backups found',
        serverName: detectedServerName,
        serverAlias,
        stats: {
          processed: 0,
          skipped: 0,
          errors: 0
        },
        backupSettings: {
          message: 'No backups found'
        }
      };
      const jsonData = buildDownloadPayload();
      if (jsonData) {
        emptyResponse.jsonData = jsonData;
      }
      return Response.json(emptyResponse);
    }

    // Step 4: Process each backup
    let processedCount = 0;
    let skippedCount = 0;
    let errorCount = 0;

    for (const backupId of backupIds) {
      lease?.assertHeld();
      // Parse schedule information and update backup settings
      const backupName = backups.find((b) => b.Backup.ID === backupId)?.Backup.Name;
      if (backupName && effectiveServerId) {
        try {
          // Get schedule information from the backup data
          const backupData = backups.find((b) => b.Backup.ID === backupId);
          if (backupData && backupData.Schedule) {
            lease?.assertHeld();
            const schedule = backupData.Schedule;
            const repeatInterval = schedule.Repeat;
            const allowedWeekDaysString = extractAllowedWeekDaysFromRule(schedule.Rule);
            const scheduleTime = schedule.Time; // Extract the next scheduled run time
            const lastRunTime = schedule.LastRun; // Extract the last successful backup time

            // Convert AllowedWeekDays string to number array
            const allowedWeekDays = parseAllowedWeekDays(allowedWeekDaysString);

            // Update backup settings with schedule info including lastRunTime
            updateBackupSettingsWithSchedule(effectiveServerId, backupName, repeatInterval, allowedWeekDays, scheduleTime, lastRunTime);
          }
        } catch (error) {
          console.error(`Error updating backup settings for ${backupName}:`, error instanceof Error ? error.message : String(error));
          if (context.automatic) errorCount++;
        }
      }
      try {
        const encodedBackupId = gateway ? encodeURIComponent(String(backupId)) : backupId;
        const logEndpoint = `${apiLogBaseEndpoint}/${encodedBackupId}/log?pagesize=999`;
        let logResponse;
        try {
          logResponse = await readDuplicati(logEndpoint);
        } catch (error) {
          console.error(`Error during log request for backup ${backupId}:`, error instanceof Error ? error.message : String(error));
          throw new Error(`Log request for backup ${backupId} failed: ${String(error)}`);
        }

        if (!logResponse.ok) {
          console.error(`Failed to get log for backup ${backupId}:`, logResponse.statusText);
          throw new Error(`Failed to get log for backup ${backupId}: ${logResponse.statusText}`);
        }

        // Increment the received count
        // receivedCount++; // Commented out as it was unused

        const rawLogs = await logResponse.json();
        if (gateway && !Array.isArray(rawLogs)) throw new Error('Invalid Duplicati gateway log response.');

        // Save every log received for download, before any Backup-operation or import checks
        if (downloadJson) {
          collectedJsonData.push({
            backupId: backupId,
            backupName: backups.find((b) => b.Backup.ID === backupId)?.Backup.Name,
            messages: toCollectedLogMessages(rawLogs)
          });
        }

        const logs: LogEntry[] = Array.isArray(rawLogs) ? rawLogs as LogEntry[] : [];
        const backupMessages = logs.filter((log) => {
          try {
            // Parse the Message string into JSON
            const messageObj = JSON.parse(log.Message);
            return messageObj?.MainOperation === 'Backup';
          } catch (error) {
            console.error('Error parsing log message:', error instanceof Error ? error.message : String(error));
            return false;
          }
        });



        for (const log of backupMessages) {
          // Parse the message string into JSON for each log entry, with error handling
          let message;
          try {
            message = JSON.parse(log.Message);
          } catch (parseError) {
            console.error(`Error parsing log.Message for backup ${backupId}:`, parseError instanceof Error ? parseError.name : "Invalid log");
            errorCount++;
            continue;
          }
          const backupDate = new Date(message.BeginTime).toISOString();

          // Check for duplicate
          const backupName = backups.find((b) => b.Backup.ID === backupId)?.Backup.Name;
          if (!backupName || !effectiveServerId) continue;

          const isDuplicate = await dbUtils.checkDuplicateBackup({
            server_id: effectiveServerId,
            backup_name: backupName,
            date: backupDate
          });

          if (isDuplicate) {
            skippedCount++;
            continue;
          }

          // Map backup status
          let status = message.ParsedResult;
          if (status === "Success" && message.WarningsActualLength > 0) {
            status = "Warning";
          }

          // Atomically recheck before insertion, including when a push report arrives concurrently.
          lease?.assertHeld();
          const inserted = db.transaction(() => {
            const duplicate = dbOps.checkDuplicateBackup.get({
              server_id: effectiveServerId,
              backup_name: backupName,
              date: backupDate,
            }) as { count: number } | undefined;
            if (duplicate && duplicate.count > 0) return false;
            dbOps.insertBackup.run({
              id: uuidv4(),
              server_id: effectiveServerId,
              backup_name: backupName,
              backup_id: backupId,
              date: backupDate,
              status: status,
              duration_seconds: parseDurationToSeconds(message.Duration),
              size: message.SizeOfExaminedFiles || 0,
              uploaded_size: message.BackendStatistics?.BytesUploaded || 0,
              examined_files: message.ExaminedFiles || 0,
              warnings: message.WarningsActualLength || 0,
              errors: message.ErrorsActualLength || 0,

              // Message arrays stored as JSON blobs
              messages_array: message.Messages ? JSON.stringify(message.Messages) : null,
              warnings_array: message.Warnings ? JSON.stringify(message.Warnings) : null,
              errors_array: message.Errors ? JSON.stringify(message.Errors) : null,
              available_backups: JSON.stringify(extractAvailableBackups(
                message.Messages ? JSON.stringify(message.Messages) : null
              )),

              // Data fields
              deleted_files: message.DeletedFiles || 0,
              deleted_folders: message.DeletedFolders || 0,
              modified_files: message.ModifiedFiles || 0,
              opened_files: message.OpenedFiles || 0,
              added_files: message.AddedFiles || 0,
              size_of_modified_files: message.SizeOfModifiedFiles || 0,
              size_of_added_files: message.SizeOfAddedFiles || 0,
              size_of_examined_files: message.SizeOfExaminedFiles || 0,
              size_of_opened_files: message.SizeOfOpenedFiles || 0,
              not_processed_files: message.NotProcessedFiles || 0,
              added_folders: message.AddedFolders || 0,
              too_large_files: message.TooLargeFiles || 0,
              files_with_error: message.FilesWithError || 0,
              modified_folders: message.ModifiedFolders || 0,
              modified_symlinks: message.ModifiedSymlinks || 0,
              added_symlinks: message.AddedSymlinks || 0,
              deleted_symlinks: message.DeletedSymlinks || 0,
              partial_backup: message.PartialBackup ? 1 : 0,
              dryrun: message.Dryrun ? 1 : 0,
              main_operation: message.MainOperation,
              parsed_result: message.ParsedResult,
              interrupted: message.Interrupted ? 1 : 0,
              version: message.Version,
              begin_time: new Date(message.BeginTime).toISOString(),
              end_time: new Date(message.EndTime).toISOString(),
              warnings_actual_length: message.WarningsActualLength || 0,
              errors_actual_length: message.ErrorsActualLength || 0,
              messages_actual_length: message.MessagesActualLength || 0,

              // BackendStatistics fields
              bytes_downloaded: message.BackendStatistics?.BytesDownloaded || 0,
              known_file_size: message.BackendStatistics?.KnownFileSize || 0,
              last_backup_date: message.BackendStatistics?.LastBackupDate ? new Date(message.BackendStatistics.LastBackupDate).toISOString() : null,
              backup_list_count: message.BackendStatistics?.BackupListCount || 0,
              reported_quota_error: message.BackendStatistics?.ReportedQuotaError ? 1 : 0,
              reported_quota_warning: message.BackendStatistics?.ReportedQuotaWarning ? 1 : 0,
              backend_main_operation: message.BackendStatistics?.MainOperation,
              backend_parsed_result: message.BackendStatistics?.ParsedResult,
              backend_interrupted: message.BackendStatistics?.Interrupted ? 1 : 0,
              backend_version: message.BackendStatistics?.Version,
              backend_begin_time: message.BackendStatistics?.BeginTime ? new Date(message.BackendStatistics.BeginTime).toISOString() : null,
              backend_duration: message.BackendStatistics?.Duration,
              backend_warnings_actual_length: message.BackendStatistics?.WarningsActualLength || 0,
              backend_errors_actual_length: message.BackendStatistics?.ErrorsActualLength || 0
            });
            return true;
          }).immediate();

          if (inserted) processedCount++;
          else skippedCount++;
        }
      } catch (error) {
        console.error(`Error processing backup ${backupId}:`, error instanceof Error ? error.message : String(error));
        errorCount++;
      }
    }

    if (importError) {
      throw new Error(importError);
    }

    lease?.assertHeld();
    // Recalculate next backup run dates after collecting new backups
    // Clear the cache to ensure fresh data is used for recalculation
    clearRequestCache();
    try {
      await getConfigBackupSettings();
    } catch (error) {
      console.error('Error recalculating next backup run dates:', error instanceof Error ? error.message : String(error));
      // Continue even if recalculation fails
    }

    const responseData: {
      success: boolean;
      serverName: string;
      serverAlias: string;
      stats: {
        processed: number;
        skipped: number;
        errors: number;
      };
      backupSettings: {
        message: string;
      };
      jsonData?: string;
    } = {
      success: true,
      serverName: detectedServerName ?? 'unknown',
      serverAlias: serverAlias,
      stats: {
        processed: processedCount,
        skipped: skippedCount,
        errors: errorCount
      },
      backupSettings: {
        message: 'Backup settings completion handled automatically'
      }
    };

    // Include JSON data if download was requested and any data was received
    const jsonData = buildDownloadPayload();
    if (jsonData) {
      responseData.jsonData = jsonData;
    }

    // Log audit event - determine status based on results
    const ipAddress = context.ipAddress;
    const userAgent = context.userAgent;
    const finalServerId = providedServerId || effectiveServerId || detectedServerName || 'unknown';
    const hasErrors = errorCount > 0;
    const status = hasErrors ? 'error' : 'success';

    await AuditLogger.log({
      userId: context.userId,
      username: context.username,
      action: 'backup_collected',
      category: 'backup',
      targetType: 'backup',
      targetId: finalServerId,
      details: {
        serverName: detectedServerName,
        serverAlias,
        ...(context.automatic ? { trigger: 'automatic' } : {}),
        processed: processedCount,
        skipped: skippedCount,
        errors: errorCount,
      },
      ipAddress,
      userAgent,
      status,
      errorMessage: hasErrors ? `Collection completed with ${errorCount} error(s)` : undefined,
    });

    return Response.json(responseData);

  } catch (error) {
    console.error('Error collecting backups:', error instanceof Error ? error.message : String(error));

    // Log audit event for collection failure
    const ipAddress = context.ipAddress;
    const userAgent = context.userAgent;
    const errorMessage = error instanceof Error ? error.message : 'Failed to collect backups';
    const finalServerId = providedServerId || 'unknown';
    const finalServerName = serverNameForError || 'unknown';

    await AuditLogger.log({
      userId: context.userId,
      username: context.username,
      action: 'backup_collected',
      category: 'backup',
      targetType: 'backup',
      targetId: finalServerId,
      details: {
        serverName: finalServerName,
        error: errorMessage,
        ...(context.automatic ? { trigger: 'automatic' } : {}),
      },
      ipAddress,
      userAgent,
      status: 'error',
      errorMessage,
    });

    const errorResponse: Record<string, unknown> = {
      error: errorMessage,
      serverName: serverNameForError
    };
    const jsonData = buildDownloadPayload(errorMessage);
    if (jsonData) {
      errorResponse.jsonData = jsonData;
    }

    return Response.json(
      errorResponse,
      { status: 500 }
    );
  } finally {
    lease?.release();
  }
}
