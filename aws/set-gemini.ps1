# Switches the live app to Gemini. You type the key here; it is hidden and goes only to AWS (not saved to a file).
# Run from any folder:  & .\hiring-app\aws\set-gemini.ps1
param([string]$Model = 'gemini-flash-lite-latest', [string]$Stack = 'hiring-app', [string]$Region = 'ap-southeast-2')
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
$env:PYTHONUTF8 = '1'

if (-not (Test-Path (Join-Path $PSScriptRoot '.build'))) { Write-Host 'Run "node aws/build.mjs" first.'; exit 1 }
$secure = Read-Host 'Paste your Gemini API key, then press Enter' -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
if ($key -notmatch '^[A-Za-z0-9_.\-]{20,}$') { Write-Host 'That does not look like an API key. Nothing was changed.'; exit 1 }

# parameters not named here keep their current values
sam deploy --template-file (Join-Path $PSScriptRoot 'template.yaml') --stack-name $Stack --region $Region --resolve-s3 `
  --capabilities CAPABILITY_IAM --no-confirm-changeset --no-progressbar `
  --parameter-overrides 'AiProvider=gemini' "GeminiModel=$Model" "GoogleApiKey=$key" | ForEach-Object { $_.Replace($key, '***') }
$code = $LASTEXITCODE
Remove-Variable key, secure
exit $code
