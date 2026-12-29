$node22bin = "C:\Users\john.kelly\.fnm\node-versions\v22.23.2\installation"
$env:PATH = "$node22bin;$env:PATH"

$tenants = @(
    "https://guu84124.apps.dynatrace.com",
    "https://lfa60087.apps.dynatrace.com",
    "https://yew24085.apps.dynatrace.com",
    "https://jeq40225.apps.dynatrace.com",
    "https://rer30726.apps.dynatrace.com",
    "https://mtb.apps.dynatrace.com",
    "https://nfs71728.apps.dynatrace.com"
)

Write-Host "Building app..."
& ".\node_modules\.bin\dt-app.ps1" deploy --environment-url $tenants[0]
if ($LASTEXITCODE -ne 0) {
    throw "Build or deployment failed for $($tenants[0]); remaining deployments were not attempted."
}

$failedTenants = @()
foreach ($tenant in $tenants[1..($tenants.Length - 1)]) {
    Write-Host "`nDeploying to $tenant..."
    & ".\node_modules\.bin\dt-app.ps1" deploy --environment-url $tenant --skip-build
    if ($LASTEXITCODE -ne 0) {
        $failedTenants += $tenant
    }
}
if ($failedTenants.Count -gt 0) {
    throw "Deployment failed for: $($failedTenants -join ', ')"
}
