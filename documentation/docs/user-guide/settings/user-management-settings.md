

# Users {/* #users */}

Manage user accounts, permissions, and access control for **duplistatus**. This section allows administrators to create, modify, and delete user accounts.

![User Management](../../assets/screen-settings-users.png)

>[!TIP] 
>The default `admin` account can be deleted. To do so, first create a new admin user, log in with that account, 
> and then delete the `admin` account.
>
> The default password for the `admin` account is `Duplistatus09`. You will be required to change it upon first login.


## Accessing User Management {/* #accessing-user-management */}

You can access the User Management section in two ways:

1. **From the User Menu**: Click the <IconButton icon="lucide:user" label="username" />   in the [Application Toolbar](../overview.md#application-toolbar) and select "Admin Users".


2. **From Settings**: Click on <IconButton icon="lucide:settings"/> and **Users** in the settings sidebar


## Creating a New User {/* #creating-a-new-user */}

1. Click the <IconButton icon="lucide:plus" label="Add User"/> button
2. Enter the user details:
   - **Username**: Must be 3-50 characters, unique, case-insensitive
   - **Admin**: Check to grant administrator privileges
   - **Require Password Change**: Check to force password change on first login
   - **Password**: 
     - Option 1: Check "Auto-generate password" to create a secure temporary password
     - Option 2: Uncheck and enter a custom password
3. Click <IconButton icon="lucide:user-plus" label="Create User" />.

## Editing a User {/* #editing-a-user */}

1. Click the <IconButton icon="lucide:edit" /> edit icon next to the user
2. Modify any of the following:
   - **Username**: Change the username (must be unique)
   - **Admin**: Toggle administrator privileges. Turning this on gives access to every server and clears a custom server list. Turning it off starts again at all servers
   - **Require Password Change**: Toggle password change requirement
3. Click <IconButton icon="lucide:check" label="Save Changes" />.

## Resetting a User Password {/* #resetting-a-user-password */}

1. Click the <IconButton icon="lucide:key-round" /> key icon next to the user
2. A suggested password is already filled in and visible. Editing it hides the password; use the view icon to show it again, then copy it
3. **Require password change on next login** is checked by default. Uncheck it if the user should keep this password
4. Click **Reset password**. The password is not shown again


## Deleting a User {/* #deleting-a-user */}

1. Click the <IconButton icon="lucide:trash-2" /> delete icon next to the user
2. Confirm the deletion in the dialog box.  **User deletion is permanent and cannot be undone.**


## Server visibility {/* #server-visibility */}

Administrators always see every server and cannot be limited. For each other account, **Server access** is one of three choices:

- **All servers** includes every current and future server.
- **Selected servers** expands a checklist. The header checkbox selects or clears the visible rows. Save shows each selected server as alias (name), with an edit icon to change the list. A new server stays hidden until it is checked. Checking none means the user sees no servers.
- **One group** limits the account to the servers currently in that [group](server-settings.md#server-groups). The row shows the group name, how many servers are in it now, and each server's alias and name. The choice is hidden until a group contains a server. Servers added to the group later become visible on the next request, and servers moved out disappear. Assigning the group does not send email. If the group is deleted, the account keeps a restricted grant and sees no servers until you choose access again.

The dashboard, server detail, backup history, charts, and settings lists then include only those servers. A direct link or API request for another server is treated as not found. External API keys are not limited by this grant.

## Account Lockout {/* #account-lockout */}

Accounts are automatically locked after multiple failed login attempts:
- **Lockout Threshold**: 5 failed attempts
- **Lockout Duration**: 15 minutes
- Locked accounts cannot log in until the lockout period expires


## Recovering Admin Access {/* #recovering-admin-access */}

If you've lost your admin password or been locked out of your account, you can recover access using the admin recovery script. See the [Admin Account Recovery](../admin-recovery.md) guide for detailed instructions on recovering administrator access in Docker environments.

If the browser shows **Access denied** (HTTP 403) before the login form, recover with [Locked Out by IP Allowlist](../troubleshooting.md#locked-out-by-ip-allowlist) instead.



## Single sign-on {/* #single-sign-on */}

Open **Single sign-on** from the user menu or Settings sidebar. OpenID Connect is optional and disabled by default.

### Administrator setup

1. Configure the deployment-owned OpenID Connect profile and private client secret as described in [Environment Variables](../../installation/environment-variables.md#optional-openid-connect-authentication).
2. Open **Settings** → **Single sign-on**, review the issuer, client ID, callback URL, signing algorithm and session lifetime, then enable single sign-on.
3. Review verified **Pending requests**. Confirm the local account and the identity provider's issuer and subject identifier before approving a request. Use **Reject** to decline the specific request, or **Revoke association** to remove an approved identity.

Keep at least one independent local administrator. A provider outage does not prevent local password login, administrative revocation, or disabling single sign-on. Disabling it ends single sign-on sessions and cancels pending requests.

### Administrator-managed association

An administrator can provision single sign-on for an existing local account without asking the user to sign in locally first.

1. Create the local user and assign the desired role and server access. For direct single sign-on, leave **Require Password Change** unchecked. You can use the password generator if the user will use single sign-on exclusively.
2. In **Settings → Single sign-on → Identity associations**, open **Administrator-managed association**.
3. Select the eligible local user. Obtain the exact OIDC subject identifier for the configured issuer and client from the identity provider's authoritative administration directory or another trusted administrative source. For Kanidm, consult the user's account UUID using the administrator's supported directory management tools. Do not substitute the username, display name or email for the subject.
4. Enter the subject, choose **Associate identity**, review the local account and exact issuer/subject, and confirm. The user can now use **Sign in with single sign-on**. Every sign-in still verifies the provider's signed token and exact subject.

Duplicate bindings are rejected. Existing role and server access grants continue to apply. Locked accounts, accounts that require a local password change, and the final independent recovery administrator cannot be associated this way. The administrator can revoke the association using the existing controls.

The user-initiated verified association flow below remains available for providers or accounts where the administrator cannot obtain the authoritative subject.
### Associate your account

1. Sign in with your existing duplistatus username and password.
2. Open **Settings** → **Single sign-on**. Enter your current local password and select **Request identity association**.
3. Authenticate at the identity provider and return to duplistatus. The verified identity awaits administrator approval for up to 15 minutes.
4. Refresh **Single sign-on** to check the association status. Once approved, you can log out and use **Sign in with single sign-on** on the login page. Your existing duplistatus permissions apply.

Single sign-on sessions require the current local password for self-service local password changes. **Logout** ends your duplistatus session. Your identity provider session may remain active and is managed by that provider.
