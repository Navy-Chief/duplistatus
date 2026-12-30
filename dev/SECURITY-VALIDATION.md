# Security enhancement validation record

This record accompanies the optional secure transport, gateway authentication and OIDC changes based on upstream release v1.6.0. The original application release was built and verified before changes. Feature work was tested in an isolated integration environment with a synthetic Duplicati server, a private CA, an mTLS gateway and a real isolated Kanidm identity provider.

## Accepted engineering validation

| Package | Validation outcome |
|---|---|
| SEC-00 | Reusable isolated integration environment verified. |
| SEC-01 | HTTPS certificate and hostname verification, explicit HTTP compatibility, optional enforced HTTPS (disabled by default), no protocol fallback or redirect following. Multiple outbound operation flows and both policy modes verified. |
| SEC-02 | Optional deployment-bound gateway authentication, verified TLS and mTLS, native password compatibility, inventory/history collection, synchronization, setup and export, original 999 historical entries per job. Migrated and fresh installations verified. |
| SEC-03A | Real isolated identity provider environment verified. A provider-level authorization-code replay limitation was documented separately. |
| SEC-03B | OIDC discovery, PKCE, signature/claim checks, transaction binding, single-use authorization state and application-side authorization-code replay rejection verified. |
| SEC-03C | Existing local accounts, verified association, administrator approval, revocation, permissions and independent local administrator recovery verified. |
| SEC-03D/E | Integrated UI, real-browser sign-in, sign-out, user-managed proof, authorization, security regression and local recovery verified; production build, lint and type checks passed. |
| SEC-03F | Administrator-managed pre-authorization of the exact provider subject, first SSO login without local proof, duplicate prevention, permissions, audit and revocation passed against real isolated Kanidm. Owner-operated browser validation passed. Existing schema and dependencies retained. |

Source candidate commit `2a1476ed10230c9be099c6dc0b5a241a4cb83331` contains the final administrator-managed association feature. The earlier accepted security feature commit is `139aaa515fb1c6be75d76b08d2223e857ace0aa0`. The accepted integrated automatic collection implementation is `bb71a6fb491cbc3aec9b562f8b9e25fa41a85928`.

## Production evaluation

A dedicated limited evaluation deployment was authorized and accepted through PROD-01D on 2026-12-30. The accepted candidate was upgraded with a protected rollback snapshot and no schema change. Existing records and accounts were retained. Verified TLS/mTLS source history and schedule comparisons matched for two genuine Duplicati instances, five jobs and 110 historical records, with no stored native passwords in gateway mode. Production SSO with an existing ordinary local account, role boundaries and retained independent recovery administrator were confirmed by the owner and database readback. Local recovery and revocation had already passed in isolated testing and repeat production checks were explicitly waived. Production SSO logout and repeated detail navigation after the upgrade were not separately observed. Provider-level replay behaviour remains an open finding with application-side mitigation verified in the lab; acceptance is limited to this evaluation.

### Seven-day operational observation (PROD-01E)

Initial observation baseline recorded 2026-12-30. The owner subsequently paused the evaluation and authorized an integrated automatic gateway collection enhancement. The enhancement was accepted, deployed and verified before the new seven-day observation began. Evaluate data freshness and accuracy across at least three normal source cycles, automatic gateway collection, SSO, stability, resource use, service continuity and defects. Dashboard display polling is independent of source collection.

Status: **integrated automatic collection accepted, deployed and first production execution verified on 2026-12-30.** Isolated automated validation passed for optional cron-based gateway collection, real timed import, concurrency and duplicate prevention, TLS failure isolation, restart/disable, and manual collection compatibility. Fresh installation and prior security regression coverage passed. No extra account or external scheduler is required. Owner-operated interactive settings review also passed, including the default controls, saved five-minute interval, actual timed execution, persisted disable and no run at the following clock boundary. Final evidence and limitations will be summarized after the restarted observation window and reviewed before upstream submission. The configured hourly in-application schedule executed successfully against both real gateway-bound servers, skipping all 110 already-current historical results with zero errors or duplicates and no remaining locks. Independent post-run source and schedule comparison matched. The owner accepted the production rollout and restarted the full seven-day observation on 2026-12-30 at 19:04:56 UTC, with earliest completion 2027-01-06 at 19:04:56 UTC. Hourly collection runs natively in the application. Final results remain pending owner review. Private deployment-specific records, credentials, identity subject values, real job names and host/network details belong in the owner's protected local engineering documentation rather than this fork.
