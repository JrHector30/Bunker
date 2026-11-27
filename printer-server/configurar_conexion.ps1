# Configura la conexión del servidor de impresión de forma oculta en %APPDATA%\BunkerPOS\.env
# Así la carpeta printer-server no expone archivos .env ni credenciales visibles al usuario.

$configDir = Join-Path $env:APPDATA "BunkerPOS"
if (-not (Test-Path $configDir)) {
    New-Item -ItemType Directory -Path $configDir -Force | Out-Null
}

$envFile = Join-Path $configDir ".env"
Write-Host "=== Configuración Segura de Búnker Printer Server ===" -ForegroundColor Cyan
$dbUrl = Read-Host "Pegue la URL de conexión (DATABASE_URL)"
$station = Read-Host "Nombre de estación (ej. Caja, Cocina) [Enter = Caja]"
if ([string]::IsNullOrWhiteSpace($station)) { $station = "Caja" }

@(
    "DATABASE_URL=`"$dbUrl`""
    "STATION_ID=`"$station`""
) | Set-Content -Path $envFile -Encoding UTF8

Write-Host "Configuración guardada de forma segura en: $envFile" -ForegroundColor Green
