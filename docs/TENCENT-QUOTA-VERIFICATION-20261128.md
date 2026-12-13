# Tencent Cloud quota verification (2026-11-28)

Verified in the signed-in Tencent Cloud Lighthouse console.

| Node | Instance | Monthly quota | Reset day | Next reset (Asia/Shanghai) | Console usage snapshot |
|---|---|---:|---:|---|---:|
| America | lhins-example01 | 512 GB | 11 | 2026-12-11 21:52:02 | approximately 16.3 GB |
| Japan | lhins-example02 | 1024 GB | 23 | 2026-12-23 18:18:15 | approximately 70.2 GB |

Both quotaVerified flags are true. Outbound usage was manually calibrated from the rounded console display (0.1 GB precision); this is a dated snapshot, not an automatic Tencent collector. The current billing cycle marker remains 2026-11.

The existing scheduler supports a reset date only and clears at the beginning of that date in the application timezone; it does not implement the exact Tencent time of day. Exact cloud reset times are retained in node notes and the table above.

Only the two quota records and audit events were changed. HongKong and proxy endpoint, credential and connection settings were preserved. No proxy restart, cloud package upgrade, or billing change was performed.

Consistent SQLite backup and source verification evidence: /opt/docker/homenet-hub/backups/tencent-quota-20261128T143816Z.
