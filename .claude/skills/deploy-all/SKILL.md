---
name: deploy-all
description: Deploy NavigatorIQ to all six configured Dynatrace tenants. Use when the user says "deploy all" or asks to deploy NavigatorIQ to all configured tenants.
---

# Deploy All

Run from the NavigatorIQ repository root on Windows:

```powershell
.\deploy-all.ps1
```

The script deploys to guu84124, lfa60087, yew24085, jeq40225, rer30726, and mtb. It builds for the first tenant and reuses that build for the others. It deploys the current working tree, including uncommitted changes.

Wait for the command to finish and report the outcome for each tenant. If the build or first deployment fails, the remaining tenants are not attempted. The script attempts all remaining tenants after later failures and reports the failed targets; do not report those deployments as successful or silently retry with a different version.
