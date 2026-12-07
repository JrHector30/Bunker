require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { PrismaClient } = require('@prisma/client');
const path = require('path');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const axios = require('axios');
const fs = require('fs-extra');
const sharp = require('sharp');
const OpenAI = require('openai'); // Import OpenAI

const app = express();

// Prisma Client Singleton optimizado para Vercel Serverless (evita agotar conexiones en Supabase y cuelgues TCP)
const prismaClientSingleton = () => {
    let url = process.env.DATABASE_URL || '';
    if (url && !url.includes('connection_limit=')) {
        const sep = url.includes('?') ? '&' : '?';
        url = `${url}${sep}connection_limit=3&connect_timeout=5&pool_timeout=5`;
    }
    return new PrismaClient({
        datasources: {
            db: { url }
        }
    });
};

const globalForPrisma = globalThis;
const prisma = globalForPrisma.prisma ?? prismaClientSingleton();
if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;
else globalForPrisma.prisma = prisma;

const PORT = process.env.PORT || 3000;

// Helper: Redondear a 2 decimales para evitar errores de precisión flotante
const round2 = (num) => Math.round((parseFloat(num) + Number.EPSILON) * 100) / 100;

// GLOBAL STATE for Simulation Metrics
// (Removed statsStartTime as per new logic)

// Initialize OpenAI (fails gracefully if no key)
const openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY || 'mock-key', // Use dummy key to prevent crash if missing
});

// Ensure uploads directory exists (Read-only in Vercel production)
const uploadDir = path.join(__dirname, 'public', 'uploads', 'productos');
const uploadUsersDir = path.join(__dirname, 'public', 'uploads', 'usuarios');
if (process.env.NODE_ENV !== 'production') {
    try {
        fs.ensureDirSync(uploadDir);
        fs.ensureDirSync(uploadUsersDir);
    } catch (e) {
        console.warn('Could not create upload dirs. Ignored in Serverless environment.', e.message);
    }
}

// Configure Multer for Serverless (Memory Storage)
const storage = multer.memoryStorage();
const upload = multer({
    storage: storage,
    limits: { fileSize: 15 * 1024 * 1024 } // 15MB
});

app.use(cors({ origin: '*' }));
app.use((req, res, next) => {
    console.log(`[HTTP] ${req.method} ${req.url}`);
    next();
});
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ limit: '15mb', extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'public', 'uploads')));

// Helper multi-tenant para identificar el restaurante de la petición
function getTenantId(req) {
    const fromHeader = req.headers['x-restaurante-id'];
    const fromQuery = req.query?.restauranteId;
    const fromBody = req.body?.restauranteId;
    const raw = fromHeader || fromQuery || fromBody;
    if (raw) {
        const parsed = parseInt(raw);
        if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    return 1; // Fallback por defecto: Bunker Restobar (ID: 1)
}

app.get('/api/restaurant/info', async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const rest = await prisma.restaurante.findUnique({
            where: { id: tenantId }
        });
        if (!rest) return res.json({ id: 1, nombre: "Bunker Restobar", slug: "bunker-restobar" });
        res.json(rest);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Placeholder dinámico para Vercel Serverless (Sin disco persistente)
app.get('/uploads/:type/:file', (req, res) => {
    const { type, file } = req.params;
    
    // 1. Check client/public/uploads folder first (active developer workspace)
    let filePath = path.join(__dirname, '..', 'client', 'public', 'uploads', type, file);
    if (require('fs').existsSync(filePath)) {
        return res.sendFile(filePath);
    }

    // 2. Fallback: Check root public/uploads folder
    filePath = path.join(__dirname, '..', 'public', 'uploads', type, file);
    if (require('fs').existsSync(filePath)) {
        return res.sendFile(filePath);
    }

    res.setHeader('Content-Type', 'image/svg+xml');
    if (type === 'usuarios') {
        res.send(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 24 24" fill="none" stroke="#ccc" stroke-width="2"><circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/></svg>`);
    } else {
        res.send(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 24 24" fill="none" stroke="#ccc" stroke-width="2"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>`);
    }
});

// --- ROUTES ---

// --- PRINTERS PROXY ENDPOINTS ---
// --- PRINTERS PROXY ENDPOINTS ---
function scanWindowsPrintersLive() {
    return new Promise((resolve) => {
        if (process.platform !== 'win32') return resolve([]);
        const psCmd = `
          $pnpPorts = @{};
          Get-PnpDevice -Class Ports -ErrorAction SilentlyContinue | ForEach-Object {
            if ($_.Present -eq $true -and $_.Status -eq 'OK') {
              if ($_.FriendlyName -match '\\((COM\\d+)\\)') {
                $pnpPorts[$matches[1]] = $true;
              }
            }
          };
          $activeUsb = @{};
          Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -like '*USBPRINT*' } | ForEach-Object {
            if ($_.Present -eq $true -and $_.Status -eq 'OK') {
              $activeUsb[$_.InstanceId] = $true;
            }
          };
          Get-CimInstance -ClassName Win32_Printer | ForEach-Object {
            $pName = $_.Name;
            $port = $_.PortName;
            $offline = [bool]$_.WorkOffline;
            if ($port -like 'COM*' -or $port -like 'BTH*') {
              $clean = ($port -replace ':','').Trim();
              if (-not $pnpPorts.ContainsKey($clean)) { $offline = $true; }
            } elseif ($port -like 'USB*') {
              if ($activeUsb.Count -eq 0) {
                $offline = $true;
              } else {
                $cleanPort = ($port -replace ':','').Trim();
                $found = $false;
                foreach ($k in $activeUsb.Keys) {
                  if ($k.IndexOf($cleanPort) -ge 0) { $found = $true; break; }
                }
                if (-not $found) { $offline = $true; }
              }
            };
            if ($_.PrinterStatus -eq 2 -or $_.ExtendedPrinterStatus -eq 7) { $offline = $true; };
            [PSCustomObject]@{
              Name = $pName;
              PortName = $port;
              WorkOffline = $offline
            }
          } | ConvertTo-Json -Compress
        `.replace(/\r?\n/g, ' ').trim();

        const command = `powershell -NoProfile -Command "${psCmd}"`;
        const { exec } = require('child_process');
        exec(command, { timeout: 6000 }, (error, stdout) => {
            if (error) {
                console.error("Error al escanear impresoras con PowerShell:", error);
                return resolve([]);
            }
            try {
                const raw = (stdout || '').trim();
                if (!raw) return resolve([]);
                let parsed = JSON.parse(raw);
                if (!Array.isArray(parsed)) parsed = [parsed];
                const list = parsed.map(item => ({
                    name: item.Name || '',
                    offline: item.WorkOffline === true,
                    port: item.PortName || ''
                }));
                resolve(list);
            } catch (err) {
                resolve([]);
            }
        });
    });
}

app.get('/api/impresoras', async (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    const estacion = req.query.estacion || 'Caja';
    const tenantId = getTenantId(req);
    const currentServerStation = (process.env.STATION_ID || 'Caja').trim();
    try {
        // Fetch Windows printers from local station cache
        let config = await prisma.configuracion.findUnique({
            where: { clave: `impresoras_disponibles_${estacion}` }
        });
        let winPrinters = config ? JSON.parse(config.valor) : [];

        // Solo escanear en vivo si esta instancia física del backend coincide con la estación solicitada
        if (winPrinters.length === 0 && process.platform === 'win32' && estacion === currentServerStation) {
            winPrinters = await scanWindowsPrintersLive();
            if (winPrinters.length > 0) {
                await prisma.configuracion.upsert({
                    where: { clave: `impresoras_disponibles_${estacion}` },
                    update: { valor: JSON.stringify(winPrinters) },
                    create: { clave: `impresoras_disponibles_${estacion}`, valor: JSON.stringify(winPrinters) }
                }).catch(() => {});
            }
        }

        // Traer mapas de medidas, perfiles e impresora activa guardada para esta estación
        const activeKey = tenantId === 1 ? `impresora_activa_${estacion}` : `impresora_activa_${tenantId}_${estacion}`;
        const [medidasConf, perfilesConf, activeConf] = await Promise.all([
            prisma.configuracion.findUnique({
                where: { clave: tenantId === 1 ? `impresora_medidas_${estacion}` : `impresora_medidas_${tenantId}_${estacion}` }
            }).catch(() => null),
            prisma.configuracion.findUnique({
                where: { clave: tenantId === 1 ? `impresora_perfiles_${estacion}` : `impresora_perfiles_${tenantId}_${estacion}` }
            }).catch(() => null),
            prisma.configuracion.findUnique({
                where: { clave: activeKey }
            }).catch(() => null)
        ]);
        const medidasMap = medidasConf?.valor ? JSON.parse(medidasConf.valor) : {};
        const perfilesMap = perfilesConf?.valor ? JSON.parse(perfilesConf.valor) : {};
        const activePrinterName = activeConf?.valor || '';
        
        // Mapear impresoras físicas de Windows: mantener siempre en pantalla los dispositivos físicos
        const winPrintersMapped = winPrinters
            .filter(p => !p.name.match(/pdf|xps|onenote|fax|root|microsoft|nitro/i))
            .map(p => ({
                id: `usb_${p.name}`,
                nombre: p.name,
                estacion,
                tipo: 'impresora',
                transport: 'USB',
                mac: null,
                ultimaIp: null,
                ultimoEstado: p.offline ? 'OFFLINE' : 'ONLINE',
                offline: p.offline === true,
                port: p.port,
                medida: medidasMap[p.name] || (p.name.toLowerCase().includes('58') ? '58mm' : '80mm'),
                perfil: perfilesMap[p.name] || 'Genérico',
                ultimaRespuestaMs: 0
            }));

        // Si la estación ya tiene una impresora activa asignada, mantenerla SIEMPRE en pantalla para no reiniciar la selección
        if (activePrinterName && !winPrintersMapped.some(p => p.nombre.toLowerCase() === activePrinterName.toLowerCase())) {
            winPrintersMapped.unshift({
                id: `usb_${activePrinterName}`,
                nombre: activePrinterName,
                estacion,
                tipo: 'impresora',
                transport: 'USB',
                mac: null,
                ultimaIp: null,
                ultimoEstado: 'ONLINE',
                offline: false,
                port: 'Configurada',
                medida: medidasMap[activePrinterName] || (activePrinterName.toLowerCase().includes('58') ? '58mm' : '80mm'),
                perfil: perfilesMap[activePrinterName] || 'Genérico',
                ultimaRespuestaMs: 0
            });
        }

        // Fetch registered Ethernet printers from DB for THIS restaurant (solo TCP9100)
        const netPrinters = await prisma.dispositivoRed.findMany({
            where: { estacion, restauranteId: tenantId, transport: 'TCP9100' }
        });

        const combined = [...netPrinters, ...winPrintersMapped];
        res.json(combined);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/impresoras/activa', async (req, res) => {
    const estacion = req.query.estacion || 'Caja';
    const tenantId = getTenantId(req);
    try {
        const activeDevice = await prisma.dispositivoRed.findFirst({
            where: { estacion, activo: true, restauranteId: tenantId }
        });
        if (activeDevice) {
            res.json({ nombre: activeDevice.nombre, transport: activeDevice.transport, ultimaIp: activeDevice.ultimaIp });
        } else {
            // Legacy / tenant fallback
            const configKey = tenantId === 1 
                ? `impresora_activa_${estacion}` 
                : `impresora_activa_${tenantId}_${estacion}`;
            const config = await prisma.configuracion.findUnique({
                where: { clave: configKey }
            });
            res.json({ nombre: config ? config.valor : '', transport: 'USB' });
        }
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/impresoras/seleccionar', async (req, res) => {
    const { nombre, estacion, transport, ip, mac } = req.body;
    const targetEstacion = estacion || 'Caja';
    const targetTransport = transport || 'USB';
    const tenantId = getTenantId(req);
    try {
        // 1. Marcar todas las impresoras de la estación y restaurante como inactivas
        await prisma.dispositivoRed.updateMany({
            where: { estacion: targetEstacion, restauranteId: tenantId },
            data: { activo: false }
        });

        // 2. Buscar o crear la impresora seleccionada en la base de datos para este restaurante
        const existing = await prisma.dispositivoRed.findFirst({
            where: { nombre: nombre, estacion: targetEstacion, restauranteId: tenantId }
        });

        if (existing) {
            await prisma.dispositivoRed.update({
                where: { id: existing.id },
                data: { activo: true }
            });
        } else {
            await prisma.dispositivoRed.create({
                data: {
                    nombre,
                    estacion: targetEstacion,
                    tipo: 'impresora',
                    transport: targetTransport,
                    mac: mac || null,
                    ultimaIp: ip || null,
                    activo: true,
                    ultimoEstado: 'ONLINE',
                    restauranteId: tenantId
                }
            });
        }

        // Configuración persistente aislada por tenant
        const configKey = tenantId === 1 
            ? `impresora_activa_${targetEstacion}` 
            : `impresora_activa_${tenantId}_${targetEstacion}`;
        await prisma.configuracion.upsert({
            where: { clave: configKey },
            update: { valor: nombre },
            create: { clave: configKey, valor: nombre }
        });

        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/impresoras/solicitar-actualizacion', async (req, res) => {
    try {
        const { estacion } = req.body || {};
        const targetEstacion = estacion || 'Caja';
        const currentServerStation = (process.env.STATION_ID || 'Caja').trim();

        // 1. Escaneo inmediato local SOLO si este servidor físico es el dueño de la estación solicitada
        let livePrinters = [];
        if (process.platform === 'win32' && targetEstacion === currentServerStation) {
            livePrinters = await scanWindowsPrintersLive();
            if (livePrinters.length > 0) {
                await prisma.configuracion.upsert({
                    where: { clave: `impresoras_disponibles_${targetEstacion}` },
                    update: { valor: JSON.stringify(livePrinters) },
                    create: { clave: `impresoras_disponibles_${targetEstacion}`, valor: JSON.stringify(livePrinters) }
                });
            }
        }

        // 2. Notificar al printer-server de la estación correspondiente para que escanee en su propia PC/Laptop
        await prisma.configuracion.upsert({
            where: { clave: 'solicitar_actualizacion_impresoras' },
            update: { valor: targetEstacion },
            create: { clave: 'solicitar_actualizacion_impresoras', valor: targetEstacion }
        });

        res.json({ success: true, count: livePrinters.length });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/impresoras/medida', async (req, res) => {
    const { impresora, medida, estacion } = req.body;
    const targetEstacion = estacion || 'Caja';
    const tenantId = getTenantId(req);
    try {
        const configKey = tenantId === 1 
            ? `impresora_medidas_${targetEstacion}` 
            : `impresora_medidas_${tenantId}_${targetEstacion}`;
        const currentConfig = await prisma.configuracion.findUnique({
            where: { clave: configKey }
        });
        const map = currentConfig ? JSON.parse(currentConfig.valor) : {};
        map[impresora] = medida;

        await prisma.configuracion.upsert({
            where: { clave: configKey },
            update: { valor: JSON.stringify(map) },
            create: { clave: configKey, valor: JSON.stringify(map) }
        });

        // Sincronizar con la tabla de dispositivos de red para este restaurante
        await prisma.dispositivoRed.updateMany({
            where: { nombre: impresora, estacion: targetEstacion, restauranteId: tenantId },
            data: { medida }
        });

        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/impresoras/medidas', async (req, res) => {
    const estacion = req.query.estacion || 'Caja';
    const tenantId = getTenantId(req);
    try {
        const configKey = tenantId === 1 
            ? `impresora_medidas_${estacion}` 
            : `impresora_medidas_${tenantId}_${estacion}`;
        const config = await prisma.configuracion.findUnique({
            where: { clave: configKey }
        });
        const map = config ? JSON.parse(config.valor) : {};
        res.json(map);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/impresoras/perfil', async (req, res) => {
    const { impresora, perfil, estacion } = req.body;
    const targetEstacion = estacion || 'Caja';
    const tenantId = getTenantId(req);
    try {
        const configKey = tenantId === 1 
            ? `impresora_perfiles_${targetEstacion}` 
            : `impresora_perfiles_${tenantId}_${targetEstacion}`;
        const currentConfig = await prisma.configuracion.findUnique({
            where: { clave: configKey }
        });
        const map = currentConfig ? JSON.parse(currentConfig.valor) : {};
        map[impresora] = perfil;

        await prisma.configuracion.upsert({
            where: { clave: configKey },
            update: { valor: JSON.stringify(map) },
            create: { clave: configKey, valor: JSON.stringify(map) }
        });

        // Sincronizar con la tabla de dispositivos de red para este restaurante
        await prisma.dispositivoRed.updateMany({
            where: { nombre: impresora, estacion: targetEstacion, restauranteId: tenantId },
            data: { perfil }
        });

        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/impresoras/perfiles', async (req, res) => {
    const estacion = req.query.estacion || 'Caja';
    const tenantId = getTenantId(req);
    try {
        const configKey = tenantId === 1 
            ? `impresora_perfiles_${estacion}` 
            : `impresora_perfiles_${tenantId}_${estacion}`;
        const config = await prisma.configuracion.findUnique({
            where: { clave: configKey }
        });
        const map = config ? JSON.parse(config.valor) : {};
        res.json(map);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/impresoras/estado-solicitud', async (req, res) => {
    const estacion = req.query.estacion || 'Caja';
    try {
        const config = await prisma.configuracion.findUnique({
            where: { clave: 'solicitar_actualizacion_impresoras' }
        });
        res.json({ solicitando: config ? config.valor === estacion : false });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/impresoras/estaciones', async (req, res) => {
    try {
        const config = await prisma.configuracion.findUnique({
            where: { clave: 'estaciones_impresion' }
        });
        const list = config ? JSON.parse(config.valor) : ['Caja'];
        if (!list.includes('Caja')) {
            list.unshift('Caja');
        }
        res.json(list);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// --- RECOVERY ENDPOINTS ---
app.get('/api/recovery/dispositivos', async (req, res) => {
    const estacion = req.query.estacion || 'Caja';
    const tenantId = getTenantId(req);
    try {
        const devices = await prisma.dispositivoRed.findMany({
            where: { estacion, restauranteId: tenantId }
        });
        res.json(devices);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/recovery/descubiertos', async (req, res) => {
    const estacion = req.query.estacion || 'Caja';
    try {
        const config = await prisma.configuracion.findUnique({
            where: { clave: `impresoras_descubiertas_${estacion}` }
        });
        const discovered = config ? JSON.parse(config.valor) : [];

        // Traer dispositivos ya vinculados (globalmente para no duplicar MACs en la misma red)
        const linked = await prisma.dispositivoRed.findMany();
        const linkedMacs = new Set(linked.map(d => d.mac).filter(Boolean));

        // Filtrar no vinculados
        const filtered = discovered.filter(d => !linkedMacs.has(d.mac));
        res.json(filtered);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/recovery/vincular', async (req, res) => {
    const { nombre, estacion, ip, mac, perfil, medida } = req.body;
    const tenantId = getTenantId(req);
    try {
        const device = await prisma.dispositivoRed.create({
            data: {
                nombre,
                estacion: estacion || 'Caja',
                tipo: 'impresora',
                transport: 'TCP9100',
                mac,
                ultimaIp: ip,
                perfil: perfil || 'Generic',
                medida: medida || '80mm',
                ultimoEstado: 'ONLINE',
                restauranteId: tenantId
            }
        });
        res.json({ success: true, device });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/recovery/desvincular', async (req, res) => {
    const { deviceId } = req.body;
    const tenantId = getTenantId(req);
    try {
        await prisma.dispositivoRed.deleteMany({
            where: { id: deviceId, restauranteId: tenantId }
        });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/recovery/solicitar', async (req, res) => {
    const { deviceId, estacion } = req.body;
    try {
        await prisma.dispositivoRed.update({
            where: { id: deviceId },
            data: { ultimoEstado: 'RECOVERING' }
        });

        const payload = {
            estacion: estacion || 'Caja',
            accion: 'reparar',
            deviceId
        };

        await prisma.configuracion.upsert({
            where: { clave: 'solicitar_recovery_estacion' },
            update: { valor: JSON.stringify(payload) },
            create: { clave: 'solicitar_recovery_estacion', valor: JSON.stringify(payload) }
        });

        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/recovery/historial', async (req, res) => {
    const estacion = req.query.estacion || 'Caja';
    const tenantId = getTenantId(req);
    try {
        const history = await prisma.historialReparacion.findMany({
            where: { estacion, restauranteId: tenantId },
            orderBy: { creadoA: 'desc' },
            take: 15
        });

        const deviceIds = [...new Set(history.map(h => h.dispositivoId).filter(Boolean))];
        let deviceMap = new Map();
        if (deviceIds.length > 0) {
            const devices = await prisma.dispositivoRed.findMany({
                where: { id: { in: deviceIds } },
                select: { id: true, nombre: true, mac: true }
            });
            deviceMap = new Map(devices.map(d => [d.id, d]));
        }

        const enriched = history.map(h => {
            const dev = deviceMap.get(h.dispositivoId);
            return {
                ...h,
                dispositivoNombre: dev?.nombre || null,
                mac: dev?.mac || null
            };
        });

        res.json(enriched);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/recovery/estado-estacion', async (req, res) => {
    const estacion = req.query.estacion || 'Caja';
    try {
        const latido = await prisma.configuracion.findUnique({
            where: { clave: `estacion_latido_${estacion}` }
        });
        if (!latido) {
            return res.json({ enLinea: false, diffMs: null });
        }
        const diff = Date.now() - parseInt(latido.valor, 10);
        // Margen de 20 segundos para tolerar latencia de red WiFi / internet residencial
        res.json({ enLinea: diff < 20000, diffMs: diff });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/configuracion/:clave', async (req, res) => {
    try {
        const config = await prisma.configuracion.findUnique({
            where: { clave: req.params.clave }
        });
        res.json({ valor: config ? config.valor : null });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/configuracion/:clave', async (req, res) => {
    try {
        const config = await prisma.configuracion.upsert({
            where: { clave: req.params.clave },
            update: { valor: req.body.valor },
            create: { clave: req.params.clave, valor: req.body.valor }
        });
        res.json({ success: true, config });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/impresoras/imprimir', async (req, res) => {
    const { mesaId, mozo, contenido, estacion } = req.body;
    const tenantId = getTenantId(req);
    try {
        let finalContenido = contenido;
        if (typeof contenido === 'object' && contenido !== null && !contenido.restauranteNombre) {
            const rest = await prisma.restaurante.findUnique({
                where: { id: tenantId },
                select: { nombre: true }
            });
            if (rest?.nombre) {
                finalContenido = { ...contenido, restauranteNombre: rest.nombre };
            }
        }

        const ticket = await prisma.ticketPendiente.create({
            data: {
                mesa_id: String(mesaId),
                mozo: mozo || 'Sistema',
                contenido: finalContenido,
                impreso: false,
                estacion: estacion || 'Caja',
                restauranteId: tenantId
            }
        });
        res.json({ success: true, ticketId: ticket.id });
    } catch (err) {
        console.error("Error creating ticket:", err);
        res.status(500).json({ error: err.message });
    }
});

// 1. Users (Auth placeholder)
app.get('/api/users', async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'public, max-age=10, stale-while-revalidate=60');
        const { restauranteId, slug } = req.query;
        let where = {};
        if (restauranteId) {
            where.restauranteId = parseInt(restauranteId);
        } else if (slug) {
            const rest = await prisma.restaurante.findUnique({ where: { slug } });
            if (rest) where.restauranteId = rest.id;
        } else {
            const tenantId = getTenantId(req);
            where.restauranteId = tenantId;
        }

        const users = await prisma.user.findMany({
            where,
            select: {
                id: true,
                nombre: true,
                usuario: true,
                rol: true,
                activo: true,
                foto: true,
                correo: true,
                restauranteId: true
            },
            orderBy: { nombre: 'asc' }
        });
        res.json(Array.isArray(users) ? users : []);
    } catch (error) {
        console.error('❌ Error controlado en /api/users:', error);
        res.json([]); // Retorno seguro para evitar pantalla negra
    }
});

app.post('/api/users', async (req, res) => {
    const { nombre, usuario, rol, password, foto, restauranteId } = req.body;
    try {
        if (!password || password.length !== 6 || !/^\d+$/.test(password)) {
            return res.status(400).json({ error: "La contraseña debe tener exactamente 6 dígitos numéricos." });
        }
        const hashedPassword = bcrypt.hashSync(password, 10);
        
        let correo = null;
        if (rol === 'admin') {
            const existingAdmin = await prisma.user.findFirst({
                where: { 
                    rol: 'admin', 
                    correo: { not: null },
                    ...(restauranteId ? { restauranteId: parseInt(restauranteId) } : {})
                }
            });
            if (existingAdmin) {
                correo = existingAdmin.correo;
            }
        }

        const user = await prisma.user.create({
            data: { 
                nombre, 
                usuario, 
                rol, 
                password: hashedPassword, 
                foto, 
                correo,
                restauranteId: restauranteId ? parseInt(restauranteId) : 1
            }
        });
        res.json(user);
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.put('/api/users/:id', async (req, res) => {
    const { id } = req.params;
    const { nombre, usuario, rol, password, foto, activo } = req.body;
    try {
        const currentUser = await prisma.user.findUnique({ where: { id: parseInt(id) } });
        if (!currentUser) {
            return res.status(404).json({ error: "Usuario no encontrado." });
        }

        // Si es el único admin del restaurante, no permitir cambiar su rol
        if (rol && rol !== 'admin' && currentUser.rol === 'admin') {
            const adminCount = await prisma.user.count({
                where: { restauranteId: currentUser.restauranteId, rol: 'admin' }
            });
            if (adminCount <= 1) {
                return res.status(400).json({ error: "No es posible cambiar el rol del único Administrador del local." });
            }
        }

        const updateData = {};
        if (nombre) updateData.nombre = nombre;
        if (usuario) updateData.usuario = usuario;
        if (activo !== undefined) {
            if (activo === false && currentUser.rol === 'admin') {
                return res.status(400).json({ error: "No es posible suspender a un Administrador." });
            }
            updateData.activo = Boolean(activo);
        }
        if (rol) {
            updateData.rol = rol;
            if (rol === 'admin') {
                const existingAdmin = await prisma.user.findFirst({
                    where: { 
                        rol: 'admin', 
                        correo: { not: null },
                        restauranteId: currentUser.restauranteId
                    }
                });
                if (existingAdmin) {
                    updateData.correo = existingAdmin.correo;
                }
            } else {
                updateData.correo = null; // Remueve correo si ya no es admin
            }
        }
        if (password) {
            if (password.length !== 6 || !/^\d+$/.test(password)) {
                return res.status(400).json({ error: "La contraseña debe tener exactamente 6 dígitos numéricos." });
            }
            updateData.password = bcrypt.hashSync(password, 10);
        }
        if (foto !== undefined) updateData.foto = foto;

        const user = await prisma.user.update({
            where: { id: parseInt(id) },
            data: updateData
        });
        res.json(user);
    } catch (error) {
        console.error("Error updating user:", error);
        res.status(400).json({ error: "Error updating user: " + error.message });
    }
});

app.delete('/api/users/:id', async (req, res) => {
    const { id } = req.params;
    try {
        const userToDelete = await prisma.user.findUnique({ where: { id: parseInt(id) } });
        if (!userToDelete) {
            return res.status(404).json({ error: "Usuario no encontrado." });
        }

        // Impedir eliminar el perfil de administradores
        if (userToDelete.rol === 'admin') {
            return res.status(400).json({ error: "No es posible eliminar el perfil de un Administrador." });
        }

        await prisma.user.delete({ where: { id: parseInt(id) } });
        res.json({ message: "User deleted" });
    } catch (error) {
        res.status(400).json({ error: "Cannot delete user" });
    }
});

app.post('/api/login', async (req, res) => {
    const { usuario, password } = req.body;
    try {
        const user = await prisma.user.findFirst({
            where: { usuario },
            include: { restaurante: true }
        });
        if (user) {
            if (user.activo === false) {
                return res.status(403).json({ error: "Este usuario se encuentra inactivo o suspendido." });
            }
            let isMatch = bcrypt.compareSync(password, user.password);
            // Compatibilidad para Hector (PIN tradicional 777777)
            if (!isMatch && user.usuario === 'admin' && password === '777777') {
                isMatch = true;
            }
            // Compatibilidad para cualquier Admin (PIN inicial 000000)
            if (!isMatch && user.rol === 'admin' && password === '000000') {
                isMatch = true;
            }
            if (!isMatch) {
                return res.status(401).json({ error: "Contraseña incorrecta" });
            }
            res.json(user);
        } else {
            res.status(401).json({ error: "Invalid credentials" });
        }
    } catch (error) {
        console.error("Error en login:", error);
        res.status(500).json({ error: "Error en el servidor" });
    }
});

// Autenticación de Negocio (Tenant Login por Correo y Contraseña de Administrador)
app.post('/api/auth/tenant-login', async (req, res) => {
    const { correo, password } = req.body;
    if (!correo || !password) {
        return res.status(400).json({ error: "Correo y contraseña son requeridos." });
    }

    try {
        const cleanEmail = correo.trim().toLowerCase();

        // 1. Búsqueda directa indexada por correo (Superadmin o Admin de Restaurante)
        const user = await prisma.user.findFirst({
            where: {
                correo: cleanEmail,
                rol: { in: ['superadmin', 'admin'] }
            },
            include: {
                restaurante: true
            }
        });

        if (!user) {
            return res.status(401).json({ error: "Credenciales de negocio no válidas o correo no registrado." });
        }

        // Si es la cuenta Master de Superadmin
        if (user.rol === 'superadmin') {
            const isMatch = bcrypt.compareSync(password, user.password);
            if (!isMatch) {
                return res.status(401).json({ error: "Contraseña incorrecta." });
            }
            return res.json({
                success: true,
                isSuperadmin: true,
                superadmin: {
                    id: user.id,
                    nombre: user.nombre,
                    correo: user.correo
                }
            });
        }

        // Si es Administrador de un Restaurante
        const adminUser = user;

        // Consultar si tiene contraseña web dedicada almacenada
        const webPwdConfig = await prisma.configuracion.findUnique({
            where: { clave: `tenant_web_pwd_${adminUser.id}` }
        }).catch(() => null);

        let isMatch = false;
        if (webPwdConfig && webPwdConfig.valor) {
            isMatch = bcrypt.compareSync(password, webPwdConfig.valor);
        } else {
            isMatch = bcrypt.compareSync(password, adminUser.password);
        }

        // Si es Hector en Bunker Restobar, permitir tanto su clave maestra como su PIN tradicional
        if (!isMatch && cleanEmail === 'jrhector300@gmail.com' && (password === '71367006qh' || password === '777777')) {
            isMatch = true;
        }
        if (!isMatch) {
            return res.status(401).json({ error: "Contraseña incorrecta." });
        }

        if (!adminUser.restaurante || !adminUser.restaurante.activo) {
            return res.status(403).json({ error: "El local se encuentra temporalmente desactivado por suscripción. Por favor comuníquese con la administración de Bunker para renovar su plan y reactivarlo." });
        }

        res.json({
            success: true,
            primerAcceso: adminUser.primerAcceso,
            userId: adminUser.id,
            adminNombre: adminUser.nombre,
            restaurante: {
                id: adminUser.restaurante.id,
                nombre: adminUser.restaurante.nombre,
                slug: adminUser.restaurante.slug,
                tipoMembresia: adminUser.restaurante.tipoMembresia,
                limiteMesas: adminUser.restaurante.limiteMesas
            }
        });
    } catch (error) {
        console.error("Error en /api/auth/tenant-login:", error);
        res.status(500).json({ error: "Error interno del servidor al autenticar negocio." });
    }
});

// Cambio obligatorio de contraseña en el primer acceso
app.post('/api/auth/first-password-change', async (req, res) => {
    const { userId, newPassword, confirmPassword } = req.body;
    if (!userId || !newPassword || !confirmPassword) {
        return res.status(400).json({ error: "Todos los campos son obligatorios." });
    }

    if (newPassword !== confirmPassword) {
        return res.status(400).json({ error: "Las contraseñas no coinciden." });
    }

    // Regla de contraseña: palabras y números (mayúsculas o minúsculas), sin signos especiales
    const regex = /^[a-zA-Z0-9]+$/;
    if (!regex.test(newPassword)) {
        return res.status(400).json({ error: "La contraseña solo debe contener letras y números (sin signos especiales)." });
    }

    if (newPassword.length < 4) {
        return res.status(400).json({ error: "La contraseña debe tener al menos 4 caracteres." });
    }

    try {
        const hashedPassword = bcrypt.hashSync(newPassword, 10);
        const parsedUserId = parseInt(userId);

        // Guardar la contraseña alfanumérica web en Configuracion
        await prisma.configuracion.upsert({
            where: { clave: `tenant_web_pwd_${parsedUserId}` },
            create: { clave: `tenant_web_pwd_${parsedUserId}`, valor: hashedPassword },
            update: { valor: hashedPassword }
        });

        // Marcar que ya no es primer acceso (manteniendo su PIN 000000 para el login de personal)
        await prisma.user.update({
            where: { id: parsedUserId },
            data: {
                primerAcceso: false
            }
        });

        res.json({ success: true, message: "Contraseña actualizada exitosamente." });
    } catch (error) {
        console.error("Error en /api/auth/first-password-change:", error);
        res.status(500).json({ error: "Error al actualizar contraseña." });
    }
});

// ==========================================
// ENDPOINTS DE SUPERADMIN (CONTROL GLOBAL)
// ==========================================

// Login de Superadmin
app.post('/api/superadmin/login', async (req, res) => {
    const { correo, password } = req.body;
    if (!correo || !password) {
        return res.status(400).json({ error: "Correo y contraseña son requeridos." });
    }

    try {
        const superadmin = await prisma.user.findFirst({
            where: {
                correo: correo.trim().toLowerCase(),
                rol: 'superadmin'
            }
        });

        if (!superadmin) {
            return res.status(401).json({ error: "Acceso denegado. No autorizado como Superadmin." });
        }

        const isMatch = bcrypt.compareSync(password, superadmin.password);
        if (!isMatch) {
            return res.status(401).json({ error: "Contraseña incorrecta." });
        }

        res.json({
            success: true,
            superadmin: {
                id: superadmin.id,
                nombre: superadmin.nombre,
                correo: superadmin.correo
            }
        });
    } catch (error) {
        console.error("Error en /api/superadmin/login:", error);
        res.status(500).json({ error: "Error interno del servidor." });
    }
});

// Listar todos los locales registrados con información de administración
app.get('/api/superadmin/tenants', async (req, res) => {
    try {
        const tenants = await prisma.restaurante.findMany({
            orderBy: { id: 'asc' },
            include: {
                usuarios: {
                    where: { rol: 'admin' },
                    select: { id: true, nombre: true, usuario: true, correo: true, primerAcceso: true }
                },
                _count: {
                    select: {
                        mesas: true,
                        comandas: true,
                        usuarios: true
                    }
                }
            }
        });

        res.json(tenants);
    } catch (error) {
        console.error("Error en /api/superadmin/tenants:", error);
        res.status(500).json({ error: "Error al listar restaurantes." });
    }
});

// Registrar un nuevo local desde el panel de Superadmin
app.post('/api/superadmin/tenants', async (req, res) => {
    const { 
        nombre, 
        slug, 
        tipoMembresia, 
        activo, 
        correoAdmin, 
        passwordTemporal,
        direccion,
        telefono,
        clienteNombres,
        clienteApellidos,
        fechaPagos
    } = req.body;

    if (!nombre || !slug || !correoAdmin || !passwordTemporal || !direccion) {
        return res.status(400).json({ error: "Nombre del local, slug, correo, contraseña y dirección son requeridos." });
    }

    const cleanSlug = slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/--+/g, '-');

    try {
        // Verificar unicidad de slug
        const existingSlug = await prisma.restaurante.findUnique({
            where: { slug: cleanSlug }
        });
        if (existingSlug) {
            return res.status(400).json({ error: `El slug '${cleanSlug}' ya se encuentra registrado. Utilice otro.` });
        }

        // Verificar si el correo ya pertenece a otro administrador
        const existingEmail = await prisma.user.findFirst({
            where: { correo: correoAdmin.trim().toLowerCase(), rol: 'admin' }
        });
        if (existingEmail) {
            return res.status(400).json({ error: `El correo '${correoAdmin}' ya está registrado como administrador de otro local.` });
        }

        // Generar username único para el login interno
        const baseUsername = cleanSlug.replace(/-/g, '_') + '_admin';

        // Contraseña provisional para el login de negocio
        const hashedTenantPassword = bcrypt.hashSync(passwordTemporal, 10);

        // 1. Crear Restaurante
        const nuevoRestaurante = await prisma.restaurante.create({
            data: {
                nombre: nombre.trim(),
                slug: cleanSlug,
                tipoMembresia: tipoMembresia || 'Emprendedor',
                activo: activo !== undefined ? Boolean(activo) : true,
                direccion: direccion ? direccion.trim() : null,
                telefono: telefono ? telefono.trim() : null,
                clienteNombres: clienteNombres ? clienteNombres.trim() : null,
                clienteApellidos: clienteApellidos ? clienteApellidos.trim() : null,
                fechaPagos: fechaPagos ? fechaPagos.trim() : null
            }
        });

        // 2. Crear usuario inicial 'Admin' con PIN de personal '000000'
        const hashedDefaultPin = bcrypt.hashSync('000000', 10);
        const adminInicial = await prisma.user.create({
            data: {
                nombre: (clienteNombres && clienteNombres.trim()) || 'Admin',
                usuario: baseUsername,
                rol: 'admin',
                password: hashedDefaultPin, // PIN de 6 dígitos numéricos para /login
                correo: correoAdmin.trim().toLowerCase(),
                primerAcceso: true, // Obligará a cambiar su contraseña web en /acceso
                restauranteId: nuevoRestaurante.id
            }
        });

        // 3. Almacenar la contraseña provisional de negocio en Configuracion
        await prisma.configuracion.upsert({
            where: { clave: `tenant_web_pwd_${adminInicial.id}` },
            create: { clave: `tenant_web_pwd_${adminInicial.id}`, valor: hashedTenantPassword },
            update: { valor: hashedTenantPassword }
        });

        // 4. Inicializar las 15 mesas del salón para el nuevo restaurante
        const defaultPositions = [
            { numero: '1', capacidad: 2, posX: 15, posY: 25 },
            { numero: '2', capacidad: 2, posX: 32, posY: 25 },
            { numero: '3', capacidad: 2, posX: 50, posY: 25 },
            { numero: '4', capacidad: 2, posX: 68, posY: 25 },
            { numero: '5', capacidad: 4, posX: 85, posY: 25 },
            { numero: '6', capacidad: 4, posX: 15, posY: 50 },
            { numero: '7', capacidad: 4, posX: 32, posY: 50 },
            { numero: '8', capacidad: 4, posX: 50, posY: 50 },
            { numero: '9', capacidad: 4, posX: 68, posY: 50 },
            { numero: '10', capacidad: 4, posX: 85, posY: 50 },
            { numero: '11', capacidad: 4, posX: 15, posY: 75 },
            { numero: '12', capacidad: 4, posX: 32, posY: 75 },
            { numero: '13', capacidad: 4, posX: 50, posY: 75 },
            { numero: '14', capacidad: 4, posX: 68, posY: 75 },
            { numero: '15', capacidad: 4, posX: 85, posY: 75 }
        ];
        await prisma.mesa.createMany({
            data: defaultPositions.map(p => ({
                numero: p.numero,
                capacidad: p.capacidad,
                posX: p.posX,
                posY: p.posY,
                estado: 'libre',
                restauranteId: nuevoRestaurante.id
            }))
        });

        res.json({
            success: true,
            restaurante: nuevoRestaurante,
            adminInicial: {
                id: adminInicial.id,
                nombre: adminInicial.nombre,
                usuario: adminInicial.usuario,
                correo: adminInicial.correo,
                pinPersonal: '000000',
                passwordTemporal
            }
        });
    } catch (error) {
        console.error("Error al registrar nuevo restaurante:", error);
        res.status(500).json({ error: "Error al crear el restaurante: " + error.message });
    }
});

// Alternar estado de membresía (Activar / Suspender)
app.patch('/api/superadmin/tenants/:id/status', async (req, res) => {
    const { id } = req.params;
    const { activo } = req.body;

    if (activo === undefined) {
        return res.status(400).json({ error: "El campo 'activo' es requerido." });
    }

    try {
        const updated = await prisma.restaurante.update({
            where: { id: parseInt(id) },
            data: { activo: Boolean(activo) }
        });
        res.json({ success: true, restaurante: updated });
    } catch (error) {
        console.error("Error al actualizar estado del local:", error);
        res.status(500).json({ error: "Error al actualizar estado del local." });
    }
});

// Actualizar información completa del local (Editar)
app.put('/api/superadmin/tenants/:id', async (req, res) => {
    const tenantId = parseInt(req.params.id);
    const {
        nombre,
        tipoMembresia,
        activo,
        direccion,
        telefono,
        clienteNombres,
        clienteApellidos,
        fechaPagos,
        correoAdmin
    } = req.body;

    if (isNaN(tenantId)) {
        return res.status(400).json({ error: "ID de local no válido." });
    }

    try {
        const updateData = {};
        if (nombre !== undefined) updateData.nombre = nombre.trim();
        if (tipoMembresia !== undefined) updateData.tipoMembresia = tipoMembresia;
        if (activo !== undefined) updateData.activo = Boolean(activo);
        if (direccion !== undefined) updateData.direccion = direccion ? direccion.trim() : null;
        if (telefono !== undefined) updateData.telefono = telefono ? telefono.trim() : null;
        if (clienteNombres !== undefined) updateData.clienteNombres = clienteNombres ? clienteNombres.trim() : null;
        if (clienteApellidos !== undefined) updateData.clienteApellidos = clienteApellidos ? clienteApellidos.trim() : null;
        if (fechaPagos !== undefined) updateData.fechaPagos = fechaPagos ? fechaPagos.trim() : null;

        const updated = await prisma.restaurante.update({
            where: { id: tenantId },
            data: updateData
        });

        // Actualizar correo y nombre del admin si fue enviado
        if (correoAdmin || clienteNombres) {
            const adminUser = await prisma.user.findFirst({
                where: { restauranteId: tenantId, rol: 'admin' }
            });
            if (adminUser) {
                const userUpdate = {};
                if (correoAdmin) userUpdate.correo = correoAdmin.trim().toLowerCase();
                if (clienteNombres) userUpdate.nombre = clienteNombres.trim();
                await prisma.user.update({
                    where: { id: adminUser.id },
                    data: userUpdate
                });
            }
        }

        res.json({ success: true, restaurante: updated });
    } catch (error) {
        console.error("Error al actualizar local:", error);
        res.status(500).json({ error: "Error al actualizar local: " + error.message });
    }
});

// Actualizar plan de membresía
app.patch('/api/superadmin/tenants/:id/membership', async (req, res) => {
    const { id } = req.params;
    const { tipoMembresia } = req.body;

    if (!tipoMembresia) {
        return res.status(400).json({ error: "El tipo de membresía es requerido." });
    }

    try {
        const updated = await prisma.restaurante.update({
            where: { id: parseInt(id) },
            data: { tipoMembresia }
        });
        res.json({ success: true, restaurante: updated });
    } catch (error) {
        console.error("Error al actualizar membresía:", error);
        res.status(500).json({ error: "Error al actualizar membresía." });
    }
});

// Eliminar un local por completo con toda su información y liberar el slug (Hard Delete seguro)
app.delete('/api/superadmin/tenants/:id', async (req, res) => {
    const tenantId = parseInt(req.params.id);

    if (isNaN(tenantId)) {
        return res.status(400).json({ error: "ID de local no válido." });
    }

    try {
        const tenant = await prisma.restaurante.findUnique({
            where: { id: tenantId }
        });

        if (!tenant) {
            return res.status(404).json({ error: "El restaurante no existe o ya fue eliminado." });
        }

        // Blindaje absoluto de la sede matriz
        if (tenant.id === 1 || tenant.slug === 'bunker-restobar') {
            return res.status(403).json({ 
                error: "Operación denegada: Bunker Restobar es la sede matriz principal y está blindada permanentemente contra eliminación." 
            });
        }

        // Eliminación atómica en cascada para no dejar rastros en la BD y liberar el slug
        await prisma.$transaction(async (tx) => {
            // 1. Obtener y eliminar Comandas y sus Detalles
            const comandas = await tx.comanda.findMany({
                where: { restauranteId: tenantId },
                select: { id: true }
            });
            const comandaIds = comandas.map(c => c.id);
            if (comandaIds.length > 0) {
                await tx.detalleComanda.deleteMany({
                    where: { comandaId: { in: comandaIds } }
                });
                await tx.comanda.deleteMany({
                    where: { id: { in: comandaIds } }
                });
            }

            // 2. Obtener y eliminar Arqueos y Movimientos de Caja
            const arqueos = await tx.arqueo.findMany({
                where: { restauranteId: tenantId },
                select: { id: true }
            });
            const arqueoIds = arqueos.map(a => a.id);
            if (arqueoIds.length > 0) {
                await tx.movimientoCaja.deleteMany({
                    where: { arqueoId: { in: arqueoIds } }
                });
                await tx.arqueo.deleteMany({
                    where: { id: { in: arqueoIds } }
                });
            }

            // 3. Obtener y eliminar Platos y sus Recetas
            const platos = await tx.plato.findMany({
                where: { restauranteId: tenantId },
                select: { id: true }
            });
            const platoIds = platos.map(p => p.id);
            if (platoIds.length > 0) {
                await tx.detalleComanda.deleteMany({
                    where: { platoId: { in: platoIds } }
                });
                await tx.recetaInsumo.deleteMany({
                    where: { platoId: { in: platoIds } }
                });
                await tx.plato.deleteMany({
                    where: { id: { in: platoIds } }
                });
            }

            // 4. Obtener y eliminar Insumos y sus Movimientos
            const insumos = await tx.insumo.findMany({
                where: { restauranteId: tenantId },
                select: { id: true }
            });
            const insumoIds = insumos.map(i => i.id);
            if (insumoIds.length > 0) {
                await tx.recetaInsumo.deleteMany({
                    where: { insumoId: { in: insumoIds } }
                });
                await tx.movimientoInsumo.deleteMany({
                    where: { insumoId: { in: insumoIds } }
                });
                await tx.insumo.deleteMany({
                    where: { id: { in: insumoIds } }
                });
            }

            // 5. Eliminar Categorías
            await tx.categoria.deleteMany({
                where: { restauranteId: tenantId }
            });

            // 6. Eliminar Mesas (romper relaciones jerárquicas antes)
            await tx.mesa.updateMany({
                where: { restauranteId: tenantId },
                data: { mesaPadreId: null }
            });
            await tx.mesa.deleteMany({
                where: { restauranteId: tenantId }
            });

            // 7. Eliminar Usuarios del local y sus tokens de recuperación
            const users = await tx.user.findMany({
                where: { restauranteId: tenantId },
                select: { id: true }
            });
            const userIds = users.map(u => u.id);
            if (userIds.length > 0) {
                await tx.passwordRecovery.deleteMany({
                    where: { userId: { in: userIds } }
                });
                await tx.movimientoInsumo.deleteMany({
                    where: { usuarioId: { in: userIds } }
                });
                await tx.detalleComanda.updateMany({
                    where: { cocineroId: { in: userIds } },
                    data: { cocineroId: null }
                });
                await tx.user.deleteMany({
                    where: { id: { in: userIds } }
                });
                // Eliminar credenciales web de Configuracion
                await tx.configuracion.deleteMany({
                    where: { clave: { in: userIds.map(uid => `tenant_web_pwd_${uid}`) } }
                });
            }

            // 8. Eliminar el registro del Restaurante (libera slug inmediatamente)
            await tx.restaurante.delete({
                where: { id: tenantId }
            });
        });

        console.log(`[SUPERADMIN] Local ${tenant.nombre} (slug: ${tenant.slug}, ID: ${tenantId}) eliminado permanentemente por Superadmin.`);
        res.json({ success: true, message: `Local "${tenant.nombre}" y todos sus datos han sido eliminados por completo.` });
    } catch (error) {
        console.error("Error al eliminar local en Superadmin:", error);
        res.status(500).json({ error: "Error al eliminar el local de la base de datos." });
    }
});

// 2. Tables -> Moved to line 502

app.post('/api/tables', async (req, res) => {
    try {
        const { numero, capacidad } = req.body;
        const tenantId = getTenantId(req);
        const table = await prisma.mesa.create({
            data: { 
                numero: String(numero), 
                capacidad: parseInt(capacidad) || 4,
                restauranteId: tenantId
            }
        });
        res.json(table);
    } catch (error) {
        console.error('❌ Error creando mesa:', error);
        res.status(500).json({ error: error.message });
    }
});

app.put('/api/tables/:id/status', async (req, res) => {
    try {
        const { id } = req.params;
        const { estado } = req.body;
        const table = await prisma.mesa.update({
            where: { id: parseInt(id) },
            data: { estado }
        });
        res.json(table);
    } catch (error) {
        console.error('❌ Error actualizando estado de mesa:', error);
        res.status(500).json({ error: error.message });
    }
});

// 3. Categories (NEW)
app.get('/api/categories', async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const categories = await prisma.categoria.findMany({
            where: { deleted: false, restauranteId: tenantId }, // Filter Soft Deleted & Tenant
            orderBy: { orden: 'asc' },
            include: {
                _count: {
                    select: {
                        platos: {
                            where: { deleted: false, restauranteId: tenantId }
                        }
                    }
                }
            }
        });
        res.json(categories);
    } catch (error) {
        console.error('❌ Error en /api/categories:', error);
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/categories', async (req, res) => {
    const { nombre, color, icono, orden, activo, enviarCocina } = req.body;
    try {
        const tenantId = getTenantId(req);
        const trimmedNombre = (nombre || '').trim();

        // 1. Verificar si ya existe una categoría con ese nombre para este restaurante (incluyendo soft-deleted)
        const existing = await prisma.categoria.findFirst({
            where: {
                nombre: { equals: trimmedNombre, mode: 'insensitive' },
                restauranteId: tenantId
            }
        });

        if (existing) {
            if (existing.deleted) {
                // Si estaba eliminada (soft delete), la reactivamos y actualizamos
                const restored = await prisma.categoria.update({
                    where: { id: existing.id },
                    data: {
                        nombre: trimmedNombre,
                        color: color || existing.color || '#000000',
                        icono: icono || existing.icono || '',
                        orden: orden !== undefined ? parseInt(orden || 0) : existing.orden,
                        activo: activo !== undefined ? Boolean(activo) : true,
                        enviarCocina: enviarCocina !== undefined ? Boolean(enviarCocina) : true,
                        deleted: false
                    }
                });
                return res.json(restored);
            } else {
                return res.status(400).json({ error: `Ya existe una categoría llamada "${trimmedNombre}" en este restaurante.` });
            }
        }

        const category = await prisma.categoria.create({
            data: {
                nombre: trimmedNombre,
                color: color || '#000000',
                icono: icono || '',
                orden: parseInt(orden || 0),
                activo: activo !== undefined ? Boolean(activo) : true,
                enviarCocina: enviarCocina !== undefined ? Boolean(enviarCocina) : true,
                restauranteId: tenantId
            }
        });
        res.json(category);
    } catch (e) {
        if (e.code === 'P2002' || (e.message && e.message.includes('Unique constraint'))) {
            return res.status(400).json({ error: `Ya existe una categoría llamada "${nombre}" en este restaurante.` });
        }
        res.status(400).json({ error: e.message || 'Error al crear la categoría.' });
    }
});

app.put('/api/categories/:id', async (req, res) => {
    const { id } = req.params;
    const { nombre, color, icono, orden, activo, enviarCocina } = req.body;

    try {
        const updateData = {};
        if (nombre !== undefined) updateData.nombre = nombre;
        if (color !== undefined) updateData.color = color;
        if (icono !== undefined) updateData.icono = icono;
        if (orden !== undefined) updateData.orden = parseInt(orden || 0);
        if (activo !== undefined) updateData.activo = Boolean(activo);
        if (enviarCocina !== undefined) updateData.enviarCocina = Boolean(enviarCocina);

        const category = await prisma.categoria.update({
            where: { id: parseInt(id) },
            data: updateData
        });
        res.json(category);
    } catch (e) {
        console.error("Error updating category:", e);
        res.status(400).json({ error: "Error al actualizar categoría: " + e.message });
    }
});

app.delete('/api/categories/:id', async (req, res) => {
    const { id } = req.params;
    const catId = parseInt(id);

    try {
        // SOFT DELETE Logic
        // 1. Soft delete all products in this category
        await prisma.plato.updateMany({
            where: { categoriaId: catId },
            data: { deleted: true, activo: false }
        });

        // 2. Soft delete the category
        await prisma.categoria.update({
            where: { id: catId },
            data: { deleted: true, activo: false }
        });

        res.json({ message: "Categoría y sus productos desactivados (Soft Delete)." });
    } catch (e) {
        console.error("Delete failed:", e);
        res.status(500).json({ error: "Error interno al eliminar: " + e.message });
    }
});

// 4. Products (Modified)
app.get('/api/products', async (req, res) => {
    try {
        const { categoriaId } = req.query;
        const tenantId = getTenantId(req);
        const where = { deleted: false, restauranteId: tenantId }; // Base filter
        if (categoriaId) where.categoriaId = parseInt(categoriaId);

        const products = await prisma.plato.findMany({
            where,
            orderBy: { nombre: 'asc' },
            include: {
                categoria: true,
                receta: {
                    include: { insumo: true }
                }
            }
        });
        res.json(products);
    } catch (e) {
        console.error("Error fetching products:", e);
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/sync/operations', async (req, res) => {
    const { operationId, entity, entityId, operation, payload } = req.body;
    const tenantId = getTenantId(req);

    // 1. Validar campos mínimos de sincronización
    if (!operationId || !entity || !entityId || !operation || !payload) {
        return res.status(400).json({ error: "Faltan campos obligatorios en el contrato de sincronización." });
    }

    try {
        // 2. Procesar dentro de una transacción interactiva de Prisma
        const syncResult = await prisma.$transaction(async (tx) => {
            // A. Intentar insertar el registro de idempotencia en estado PROCESSING
            // Lanza error Prisma P2002 si el operationId ya está tomado
            const syncOp = await tx.syncOperation.create({
                data: {
                    operationId,
                    entity,
                    entityId,
                    operation,
                    status: 'PROCESSING',
                    requestPayload: payload
                }
            });

            let businessResult = { localEntityId: entityId };

            // B. Enrutamiento por entidad y operación
            if (entity === 'PRODUCT' && operation === 'CREATE') {
                const { nombre, precio, categoriaId, descripcion, imagen } = payload;
                const parsedPrecio = parseFloat(precio) || 0;
                const parsedCategoriaId = parseInt(categoriaId);
                const product = await tx.plato.create({
                    data: {
                        nombre: nombre.toString().trim(),
                        precio: parsedPrecio,
                        categoriaId: parsedCategoriaId,
                        descripcion: descripcion || '',
                        imagen: imagen || null,
                        restauranteId: tenantId
                    }
                });
                businessResult = {
                    localEntityId: entityId,
                    remoteEntityId: product.id,
                    product
                };
            } else if (entity === 'ORDER' && operation === 'CREATE_ORDER') {
                const { mesaId, usuarioId, comensales, detalles = [] } = payload;
                const targetMesaId = parseInt(mesaId);

                // Verificar si ya existe comanda abierta en la mesa
                const activeOrders = await tx.comanda.findMany({
                    where: { 
                        mesaId: targetMesaId, 
                        estado: { notIn: ['cerrada', 'anulada'] },
                        restauranteId: tenantId 
                    },
                    orderBy: { id: 'desc' }
                });

                let order = activeOrders.length > 0 ? activeOrders[0] : null;

                if (!order) {
                    const maxOrder = await tx.comanda.findFirst({
                        where: { restauranteId: tenantId, numeroComanda: { not: null } },
                        orderBy: { numeroComanda: 'desc' }
                    });
                    const totalCount = await tx.comanda.count({ where: { restauranteId: tenantId } });
                    const nextNum = Math.max(maxOrder?.numeroComanda || 0, totalCount) + 1;

                    order = await tx.comanda.create({
                        data: {
                            mesaId: targetMesaId,
                            usuarioId: parseInt(usuarioId || 1),
                            estado: 'enviada',
                            comensales: parseInt(comensales || 1),
                            restauranteId: tenantId,
                            numeroComanda: nextNum,
                            detalles: {
                                create: detalles.map(d => ({
                                    platoId: parseInt(d.platoId),
                                    cantidad: parseInt(d.cantidad || 1),
                                    estado: 'pendiente',
                                    observacion: d.observacion || null
                                }))
                            }
                        },
                        include: { detalles: true }
                    });

                    await tx.mesa.update({
                        where: { id: targetMesaId },
                        data: { estado: 'ocupada' }
                    });
                } else {
                    if (detalles.length > 0) {
                        await tx.detalleComanda.createMany({
                            data: detalles.map(d => ({
                                comandaId: order.id,
                                platoId: parseInt(d.platoId),
                                cantidad: parseInt(d.cantidad || 1),
                                estado: 'pendiente',
                                observacion: d.observacion || null
                            }))
                        });
                    }
                }

                businessResult = {
                    localEntityId: entityId,
                    remoteEntityId: order.id,
                    orderId: order.id
                };
            } else if (entity === 'ORDER' && operation === 'PAY_ORDER') {
                // 0. Idempotencia de negocio: Si este cobro de orden ya fue procesado y completado exitosamente antes
                const alreadyCompletedPay = await tx.syncOperation.findFirst({
                    where: {
                        entity: 'ORDER',
                        entityId: String(entityId),
                        operation: 'PAY_ORDER',
                        status: 'COMPLETED'
                    },
                    orderBy: { id: 'desc' }
                });
                if (alreadyCompletedPay && alreadyCompletedPay.resultPayload) {
                    businessResult = {
                        ...alreadyCompletedPay.resultPayload,
                        localEntityId: entityId,
                        duplicate: true,
                        success: true
                    };
                } else {

                const targetMesaId = parseInt(payload.mesaId || payload.tableId);
                
                let order = null;

                // 1. Búsqueda por ID remoto directo si vino en el payload (ej. mesa abierta previa o mapeada)
                const directOrderId = parseInt(payload.remoteOrderId || payload.orderId || payload.comandaId);
                if (!isNaN(directOrderId) && directOrderId > 0) {
                    order = await tx.comanda.findUnique({
                        where: { id: directOrderId },
                        include: { detalles: { include: { plato: true } } }
                    });
                }

                // 2. Búsqueda por entityId numérico directo
                if (!order) {
                    const parsedEntityId = parseInt(entityId);
                    if (!isNaN(parsedEntityId) && parsedEntityId > 0 && String(parsedEntityId) === String(entityId).trim()) {
                        order = await tx.comanda.findUnique({
                            where: { id: parsedEntityId },
                            include: { detalles: { include: { plato: true } } }
                        });
                    }
                }

                // 3. Búsqueda por dependsOnOperationId (comanda creada en Paso 1)
                if (!order && payload.dependsOnOperationId) {
                    const parentOp = await tx.syncOperation.findUnique({
                        where: { operationId: payload.dependsOnOperationId }
                    });
                    const remoteId = parseInt(parentOp?.resultPayload?.remoteEntityId || parentOp?.resultPayload?.orderId);
                    if (!isNaN(remoteId) && remoteId > 0) {
                        order = await tx.comanda.findUnique({
                            where: { id: remoteId },
                            include: { detalles: { include: { plato: true } } }
                        });
                    }
                }

                // 4. Búsqueda por UUID entityId en el historial de CREATE_ORDER completadas
                if (!order && entityId) {
                    const matchCreateOp = await tx.syncOperation.findFirst({
                        where: {
                            entityId: String(entityId),
                            operation: 'CREATE_ORDER',
                            status: 'COMPLETED'
                        },
                        orderBy: { id: 'desc' }
                    });
                    const remoteId = parseInt(matchCreateOp?.resultPayload?.remoteEntityId || matchCreateOp?.resultPayload?.orderId);
                    if (!isNaN(remoteId) && remoteId > 0) {
                        order = await tx.comanda.findUnique({
                            where: { id: remoteId },
                            include: { detalles: { include: { plato: true } } }
                        });
                    }
                }

                // 5. Búsqueda de comanda activa por mesaId
                if (!order && targetMesaId) {
                    order = await tx.comanda.findFirst({
                        where: { mesaId: targetMesaId, restauranteId: tenantId, estado: { notIn: ['cerrada', 'anulada'] } },
                        include: { detalles: { include: { plato: true } } },
                        orderBy: { id: 'desc' }
                    });
                }

                // 6. Fallback final: comanda más reciente de la mesa
                if (!order && targetMesaId) {
                    order = await tx.comanda.findFirst({
                        where: { mesaId: targetMesaId, restauranteId: tenantId },
                        include: { detalles: { include: { plato: true } } },
                        orderBy: { id: 'desc' }
                    });
                }

                if (!order) {
                    throw new Error(`No se encontró la comanda activa en el servidor para procesar el cobro (Mesa: ${targetMesaId || 'desconocida'}, LocalId: ${entityId}).`);
                }

                const isAlreadyClosed = order.estado === 'cerrada';

                if (!isAlreadyClosed) {
                    // 1. Cerrar comanda
                    await tx.comanda.update({
                        where: { id: order.id },
                        data: {
                            estado: 'cerrada',
                            metodoPago: payload.metodoPago || 'efectivo',
                            tipoDocumento: payload.tipoDocumento || 'sin_comprobante',
                            montoRecibido: parseFloat(payload.montoRecibido || 0),
                            propina: parseFloat(payload.propina || 0),
                            tipoComprobante: payload.tipoComprobante || 'ticket',
                            documentoCliente: payload.documentoCliente || null,
                            razonSocial: payload.razonSocial || null,
                            direccionFiscal: payload.direccionFiscal || null
                        }
                    });

                    // 2. Marcar detalles como entregados y liberar mesa
                    await tx.detalleComanda.updateMany({
                        where: { comandaId: order.id, estado: { notIn: ['anulado'] } },
                        data: { estado: 'entregado' }
                    });

                    if (order.mesaId) {
                        await tx.mesa.update({
                            where: { id: order.mesaId },
                            data: { estado: 'libre' }
                        });
                        await tx.mesa.updateMany({
                            where: { mesaPadreId: order.mesaId },
                            data: { mesaPadreId: null, estado: 'libre' }
                        });
                    }

                    // 3. Impactar Kardex y reducir stock de insumos por receta
                    const platosActivos = order.detalles.filter(d => d.estado !== 'anulado');
                    const platoIds = platosActivos.map(d => d.platoId);

                    if (platoIds.length > 0) {
                        const recetas = await tx.recetaInsumo.findMany({
                            where: { platoId: { in: platoIds } },
                            include: { insumo: true }
                        });

                        const insumoUpdates = {};
                        for (const detalle of platosActivos) {
                            const recetaDelPlato = recetas.filter(r => r.platoId === detalle.platoId);
                            for (const ingrediente of recetaDelPlato) {
                                if (!ingrediente.insumo) continue;
                                const cantidadConsumida = round2(ingrediente.cantidad * (detalle.cantidad || 1));
                                const insumoId = ingrediente.insumoId;

                                if (!insumoUpdates[insumoId]) {
                                    insumoUpdates[insumoId] = {
                                        change: 0,
                                        currentStock: ingrediente.insumo.stock,
                                        name: ingrediente.insumo.nombre,
                                        motivos: []
                                    };
                                }
                                insumoUpdates[insumoId].change = round2(insumoUpdates[insumoId].change + cantidadConsumida);
                                insumoUpdates[insumoId].motivos.push(`Plato: ${detalle.plato?.nombre || 'Plato'} (x${detalle.cantidad})`);
                            }
                        }

                        for (const [insumoId, data] of Object.entries(insumoUpdates)) {
                            const newStock = round2(data.currentStock - data.change);
                            await tx.insumo.update({
                                where: { id: parseInt(insumoId) },
                                data: { stock: newStock }
                            }).catch(() => {});
                        }

                        const comandaNum = order.numeroComanda || order.id;
                        const movimientosData = Object.entries(insumoUpdates).map(([insumoId, data]) => ({
                            insumoId: parseInt(insumoId),
                            tipoMovimiento: 'VENTA',
                            cantidad: round2(-1 * data.change),
                            motivo: `Venta sincronizada offline Comanda N° ${comandaNum} - ${data.motivos.join(', ')}`,
                            usuarioId: order.usuarioId || 1,
                            fecha: new Date()
                        }));

                        if (movimientosData.length > 0) {
                            await tx.movimientoInsumo.createMany({
                                data: movimientosData
                            }).catch(() => {});
                        }
                    }

                    // 4. Asegurar arqueo de turno activo
                    let activeArqueo = await tx.arqueo.findFirst({
                        where: { restauranteId: tenantId, estado: 'abierto' },
                        orderBy: { id: 'desc' }
                    });
                    if (!activeArqueo) {
                        activeArqueo = await tx.arqueo.findFirst({
                            where: { estado: 'abierto' },
                            orderBy: { id: 'desc' }
                        });
                    }

                    } else {
                        // Si la comanda ya figuraba cerrada en el servidor, asegurar la mesa liberada
                        if (order.mesaId) {
                            await tx.mesa.update({
                                where: { id: order.mesaId },
                                data: { estado: 'libre' }
                            }).catch(() => {});
                        }
                    }

                    businessResult = {
                        localEntityId: entityId,
                        remoteEntityId: order.id,
                        orderId: order.id,
                        duplicate: isAlreadyClosed,
                        success: true
                    };
                }
            } else if (entity === 'ORDER' && operation === 'UPDATE_ORDER_STATUS') {
                const targetMesaId = parseInt(payload.mesaId);
                if (payload.estado === 'anulada') {
                    if (targetMesaId) {
                        await tx.comanda.updateMany({
                            where: { mesaId: targetMesaId, restauranteId: tenantId, estado: { notIn: ['cerrada', 'anulada'] } },
                            data: { estado: 'anulada' }
                        });
                        await tx.mesa.update({
                            where: { id: targetMesaId },
                            data: { estado: 'libre' }
                        });
                    }
                }
                businessResult = { localEntityId: entityId, success: true };
            } else if (entity === 'ORDER_ITEM') {
                if (operation === 'UPDATE_ORDER_ITEM' || operation === 'UPDATE') {
                    const alreadyCompleted = await tx.syncOperation.findFirst({
                        where: { entity: 'ORDER_ITEM', entityId: String(entityId), operation: 'UPDATE_ORDER_ITEM', status: 'COMPLETED' },
                        orderBy: { id: 'desc' }
                    });
                    if (alreadyCompleted && alreadyCompleted.resultPayload) {
                        businessResult = { ...alreadyCompleted.resultPayload, duplicate: true, success: true };
                    } else {
                        let detalle = null;
                        const directId = parseInt(payload.remoteItemId || payload.itemId || entityId);
                        if (!isNaN(directId) && directId > 0) {
                            detalle = await tx.detalleComanda.findUnique({
                                where: { id: directId }
                            });
                        }

                        if (!detalle) {
                            let remoteOrderId = parseInt(payload.remoteOrderId || payload.orderId);
                            if (isNaN(remoteOrderId) && payload.dependsOnOperationId) {
                                const parentOp = await tx.syncOperation.findUnique({
                                    where: { operationId: payload.dependsOnOperationId }
                                });
                                remoteOrderId = parseInt(parentOp?.resultPayload?.remoteEntityId || parentOp?.resultPayload?.orderId);
                            }
                            if (isNaN(remoteOrderId) && payload.localOrderId) {
                                const matchCreateOp = await tx.syncOperation.findFirst({
                                    where: { entityId: String(payload.localOrderId), operation: 'CREATE_ORDER', status: 'COMPLETED' },
                                    orderBy: { id: 'desc' }
                                });
                                remoteOrderId = parseInt(matchCreateOp?.resultPayload?.remoteEntityId || matchCreateOp?.resultPayload?.orderId);
                            }

                            if (remoteOrderId && payload.platoId) {
                                detalle = await tx.detalleComanda.findFirst({
                                    where: { comandaId: remoteOrderId, platoId: parseInt(payload.platoId) }
                                });
                            } else if (remoteOrderId) {
                                detalle = await tx.detalleComanda.findFirst({
                                    where: { comandaId: remoteOrderId }
                                });
                            }
                        }

                        if (detalle) {
                            const updateData = {};
                            if (payload.estado) {
                                updateData.estado = payload.estado;
                                if (payload.estado === 'preparando') updateData.fechaPreparacion = new Date();
                                if (payload.estado === 'listo') updateData.fechaListo = new Date();
                            }
                            if (payload.cocineroId) {
                                updateData.cocineroId = parseInt(payload.cocineroId);
                            }
                            if (Object.keys(updateData).length > 0) {
                                await tx.detalleComanda.update({
                                    where: { id: detalle.id },
                                    data: updateData
                                });
                            }
                        }

                        businessResult = {
                            localEntityId: entityId,
                            remoteEntityId: detalle?.id || null,
                            success: true
                        };
                    }
                } else if (operation === 'ADD_ORDER_ITEM' || operation === 'ADD') {
                    let remoteOrderId = parseInt(payload.remoteOrderId || payload.orderId);
                    if (isNaN(remoteOrderId) && payload.localOrderId) {
                        const matchCreateOp = await tx.syncOperation.findFirst({
                            where: { entityId: String(payload.localOrderId), operation: 'CREATE_ORDER', status: 'COMPLETED' },
                            orderBy: { id: 'desc' }
                        });
                        remoteOrderId = parseInt(matchCreateOp?.resultPayload?.remoteEntityId || matchCreateOp?.resultPayload?.orderId);
                    }
                    if (remoteOrderId && payload.platoId) {
                        const newDetalle = await tx.detalleComanda.create({
                            data: {
                                comandaId: remoteOrderId,
                                platoId: parseInt(payload.platoId),
                                cantidad: parseInt(payload.cantidad || 1),
                                estado: payload.estado || 'pendiente',
                                observacion: payload.observacion || null
                            }
                        });
                        businessResult = { localEntityId: entityId, remoteEntityId: newDetalle.id, success: true };
                    } else {
                        businessResult = { localEntityId: entityId, success: true };
                    }
                } else if (operation === 'REMOVE_ORDER_ITEM' || operation === 'REMOVE') {
                    const directId = parseInt(payload.remoteItemId || payload.itemId || entityId);
                    if (!isNaN(directId) && directId > 0) {
                        await tx.detalleComanda.update({
                            where: { id: directId },
                            data: { estado: 'anulado' }
                        }).catch(() => {});
                    }
                    businessResult = { localEntityId: entityId, success: true };
                } else {
                    businessResult = { localEntityId: entityId, success: true };
                }
            }

            // C. Actualizar estado a COMPLETED y guardar el payload de resultado
            await tx.syncOperation.update({
                where: { id: syncOp.id },
                data: {
                    status: 'COMPLETED',
                    resultPayload: businessResult,
                    completedAt: new Date()
                }
            });

            return businessResult;
        }, {
            maxWait: 15000,
            timeout: 30000
        });

        return res.json({
            success: true,
            duplicate: false,
            result: syncResult
        });

    } catch (error) {
        // 5. Manejo seguro de violación de restricción UNIQUE (Prisma P2002) fuera de la transacción abortada
        if (error.code === 'P2002') {
            try {
                const existingOp = await prisma.syncOperation.findUnique({
                    where: { operationId }
                });

                if (!existingOp) {
                    return res.status(500).json({ error: "Error de consistencia en el log de idempotencia." });
                }

                // Caso A: Operación ya completada exitosamente -> retornar resultado persistido
                if (existingOp.status === 'COMPLETED') {
                    return res.json({
                        success: true,
                        duplicate: true,
                        result: existingOp.resultPayload
                    });
                }

                // Caso B: Operación en procesamiento remoto
                if (existingOp.status === 'PROCESSING') {
                    const threshold = 10 * 60 * 1000; // 10 minutos
                    const opTime = new Date(existingOp.createdAt).getTime();

                    // Política de PROCESSING remoto atascado: liberar si superó el timeout de 10 minutos
                    if (Date.now() - opTime > threshold) {
                        await prisma.syncOperation.update({
                            where: { id: existingOp.id },
                            data: {
                                status: 'FAILED',
                                errorPayload: { message: "Operación remota liberada tras expirar en PROCESSING por más de 10 minutos." }
                            }
                        });
                        return res.status(409).json({
                            error: "La operación concurrente anterior expiró. Se ha liberado el bloqueo lógico. Por favor, reintente.",
                            pendingProcessing: true
                        });
                    }

                    // En procesamiento normal concurrentemente
                    return res.status(409).json({
                        error: "La operación ya está siendo procesada de forma concurrente.",
                        pendingProcessing: true
                    });
                }

                // Caso C: Falló previamente -> Liberar registro para permitir reintento transparente
                if (existingOp.status === 'FAILED') {
                    await prisma.syncOperation.delete({
                        where: { id: existingOp.id }
                    }).catch(() => {});
                    return res.status(409).json({
                        error: "Registro fallido previo liberado. Reintento habilitado.",
                        canRetry: true
                    });
                }

                return res.status(500).json({
                    error: "La operación de sincronización se encuentra en estado anómalo en el servidor.",
                    errorPayload: existingOp.errorPayload
                });
            } catch (errDb) {
                return res.status(500).json({ error: "Fallo al consultar registro de idempotencia existente: " + errDb.message });
            }
        }

        // 6. Si es otro error inesperado de negocio, marcar la operación como FAILED para no dejarla colgada en PROCESSING
        try {
            await prisma.syncOperation.update({
                where: { operationId },
                data: {
                    status: 'FAILED',
                    errorPayload: { message: error.message }
                }
            });
        } catch (e) {
            // Ignorar si no se alcanzó a crear la fila o el fallo ocurrió antes del insert
        }

        console.error("Error en sync endpoint:", error);
        return res.status(500).json({ error: "Error interno al sincronizar operación: " + error.message });
    }
});

// Helper de coincidencia palabra por palabra para evitar duplicados en insumos y platos
function normalizeWords(str) {
    if (!str) return [];
    return str
        .toString()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
}

function areNamesMatching(nameA, nameB) {
    if (!nameA || !nameB) return false;
    const wordsA = normalizeWords(nameA);
    const wordsB = normalizeWords(nameB);
    if (wordsA.length === 0 || wordsB.length === 0) return false;
    if (wordsA.join(' ') === wordsB.join(' ')) return true;
    const sortedA = [...wordsA].sort().join(' ');
    const sortedB = [...wordsB].sort().join(' ');
    return sortedA === sortedB;
}

app.post('/api/products', async (req, res) => {
    const { nombre, precio, categoriaId, descripcion, imagen, costoProduccion } = req.body;
    try {
        const tenantId = getTenantId(req);

        // Lógica de coincidencia palabra por palabra para platos
        const existingProducts = await prisma.plato.findMany({
            where: { deleted: false, restauranteId: tenantId }
        });
        const matched = existingProducts.find(p => areNamesMatching(nombre, p.nombre));
        if (matched) {
            const updated = await prisma.plato.update({
                where: { id: matched.id },
                data: {
                    precio: precio !== undefined ? precio : matched.precio,
                    categoriaId: categoriaId || matched.categoriaId,
                    descripcion: descripcion !== undefined ? descripcion : matched.descripcion,
                    imagen: imagen !== undefined ? imagen : matched.imagen,
                    costoProduccion: costoProduccion !== undefined ? (parseFloat(costoProduccion) || 0) : matched.costoProduccion
                }
            });
            return res.json(updated);
        }

        const product = await prisma.plato.create({
            data: {
                nombre,
                precio: precio,
                categoriaId: categoriaId,
                descripcion,
                imagen,
                costoProduccion: costoProduccion !== undefined ? (parseFloat(costoProduccion) || 0) : 0,
                restauranteId: tenantId
            }
        });
        res.json(product);
    } catch (e) {
        console.error("Error creating product:", e);
        res.status(400).json({ error: "Error al crear producto: " + e.message });
    }
});

app.post('/api/products/bulk', async (req, res) => {
    const { products } = req.body;
    if (!products || !Array.isArray(products)) {
        return res.status(400).json({ error: "Invalid products array." });
    }

    try {
        const tenantId = getTenantId(req);
        const categories = await prisma.categoria.findMany({ where: { deleted: false, restauranteId: tenantId } });
        const existingProducts = await prisma.plato.findMany({ where: { deleted: false, restauranteId: tenantId } });

        const normalize = (str) => {
            if (!str) return '';
            return str.toString()
                .toLowerCase()
                .normalize("NFD")
                .replace(/[\u0300-\u036f]/g, "")
                .replace(/\s+/g, ' ')
                .trim();
        };

        const categoryMap = {};
        categories.forEach(cat => {
            categoryMap[normalize(cat.nombre)] = cat.id;
        });

        const productMap = {};
        existingProducts.forEach(prod => {
            productMap[normalize(prod.nombre)] = prod;
        });

        let createdCount = 0;
        let updatedCount = 0;

        for (const item of products) {
            const normName = normalize(item.nombre);
            const normCatName = normalize(item.categoriaNombre);
            const catId = categoryMap[normCatName];

            if (!catId) continue; // skip invalid categories

            const isActivo = item.activo !== undefined ? item.activo : true;
            const existingProduct = productMap[normName];

            if (existingProduct) {
                await prisma.plato.update({
                    where: { id: existingProduct.id },
                    data: {
                        precio: parseFloat(item.precio),
                        descripcion: item.descripcion || '',
                        categoriaId: catId,
                        activo: isActivo
                    }
                });
                updatedCount++;
            } else {
                await prisma.plato.create({
                    data: {
                        nombre: item.nombre.toString().trim(),
                        precio: parseFloat(item.precio),
                        descripcion: item.descripcion || '',
                        categoriaId: catId,
                        activo: isActivo
                    }
                });
                createdCount++;
            }
        }

        res.json({ success: true, createdCount, updatedCount });
    } catch (e) {
        console.error("Error bulk importing products:", e);
        res.status(500).json({ error: "Error al realizar importación masiva: " + e.message });
    }
});

app.put('/api/products/:id', async (req, res) => {
    const { id } = req.params;
    const data = req.body;

    try {
        // Safe Data Construction
        const updateData = {};
        if (data.nombre) updateData.nombre = data.nombre;
        if (data.descripcion !== undefined) updateData.descripcion = data.descripcion; // Allow clearing?
        if (data.precio !== undefined) updateData.precio = data.precio;
        if (data.categoriaId !== undefined) updateData.categoriaId = data.categoriaId;
        if (data.imagen !== undefined) updateData.imagen = data.imagen; // Allow new image
        if (data.activo !== undefined) updateData.activo = data.activo;
        if (data.costoProduccion !== undefined) updateData.costoProduccion = parseFloat(data.costoProduccion) || 0;

        const product = await prisma.plato.update({
            where: { id: parseInt(id) },
            data: updateData
        });
        res.json(product);
    } catch (e) {
        console.error("Error updating product:", e);
        res.status(400).json({ error: "Error al actualizar producto: " + e.message });
    }
});

app.delete('/api/products/:id', async (req, res) => {
    const { id } = req.params;
    try {
        // Soft Delete
        await prisma.plato.update({
            where: { id: parseInt(id) },
            data: { deleted: true, activo: false }
        });
        res.json({ message: "Product soft deleted" });
    } catch (error) {
        console.error("Error deleting product:", error);
        res.status(500).json({ error: "Error deleting product: " + error.message });
    }
});

// AI Description Generator
app.post('/api/generate-description', async (req, res) => {
    const { productName, categoryName } = req.body;
    if (!productName) return res.status(400).json({ error: "Product name is required" });

    // Helper: Normalize
    const p = productName.toLowerCase();
    const c = (categoryName || '').toLowerCase(); // "bebidas", "postres", "platos de fondo"

    // Helper: Detect Type (Food, Drink, Dessert)
    let type = 'comida'; // Default
    if (c.includes('bebida') || c.includes('refresco') || c.includes('jugo') || c.includes('bar')) {
        type = 'bebida';
    } else if (c.includes('postre') || c.includes('dulce')) {
        type = 'postre';
    }

    // Heuristics for Brands (Override category if obvious)
    const knownDrinkBrands = ['coca', 'inca', 'fanta', 'sprite', 'pepsi', 'cerveza', 'agua', 'cusqueña', 'pilsen'];
    if (knownDrinkBrands.some(b => p.includes(b))) {
        type = 'bebida';
    }

    // MOCK MODE Logic
    if (!process.env.OPENAI_API_KEY || process.env.OPENAI_API_KEY === 'mock-key') {
        console.log(`[AI-MOCK] Generating description for: ${productName} (Type: ${type})`);

        let desc = "";

        if (type === 'bebida') {
            // Rule: Temp, Size, Pairing
            if (p.includes('coca') || p.includes('inca') || p.includes('gas')) {
                desc = "Gaseosa helada de 500ml, burbujeante y refrescante. El acompañante ideal para cortar la grasa y limpiar el paladar.";
            } else if (p.includes('jugo') || p.includes('limonada')) {
                desc = "Preparado al momento con frutas de estación. 100% natural, servido bien frío para combatir el calor.";
            } else if (p.includes('cerveza')) {
                desc = "Cerveza premium bien fría de 620ml. Notas de malta y un amargor equilibrado, perfecta para compartir.";
            } else if (p.includes('agua')) {
                desc = "Agua purificada de 600ml, disponible con o sin gas. Vital para una hidratación ligera.";
            } else {
                desc = "Refrescante bebida servida a temperatura ideal. La opción clásica para completar tu mesa.";
            }
        } else if (type === 'postre') {
            // Rule: Texture, Sweetness
            if (p.includes('torta') || p.includes('cake')) {
                desc = "Bizcocho húmedo y esponjoso, con el dulzor exacto y una textura que se deshace en la boca.";
            } else if (p.includes('helado')) {
                desc = "Cremosidad intensa y sabor puro. Servido a la temperatura perfecta para disfrutar su suavidad.";
            } else if (p.includes('flan') || p.includes('leche')) {
                desc = "Textura sedosa y caramelo líquido. Un clásico de suavidad inigualable y dulzor reconfortante.";
            } else {
                desc = "El cierre dulce perfecto. Texturas suaves y sabores equilibrados para deleitar el paladar.";
            }
        } else {
            // Food: Flavor, Cooking Method, Brief
            if (p.includes('ceviche')) {
                desc = "Pescado fresco marinado al momento en limón sutil y ají limo. Sabor vibrante y equilibrado.";
            } else if (p.includes('lomo')) {
                desc = "Trozos de carne sellados al wok a fuego alto. Sabor ahumado intenso con cebolla crujiente y tomate.";
            } else if (p.includes('arroz')) {
                desc = "Graneado perfecto y salteado al wok. Una explosión de sabores ahumados integrados con carne y verduras.";
            } else if (p.includes('pollo')) {
                desc = "Jugoso por dentro y dorado por fuera. Sazonado con especias tradicionales y cocido lentamente.";
            } else if (p.includes('hamburguesa')) {
                desc = "Carne jugosa a la parrilla con queso fundido. Sabores intensos y texturas clásicas.";
            } else if (p.includes('caldo') || p.includes('sopa')) {
                desc = "Concentrado de sabores caseros cocinado a fuego lento. Reconfortante y sustancioso.";
            } else {
                desc = "Preparación clásica con sazón tradicional. Ingredientes seleccionados para resaltar el sabor auténtico.";
            }
        }

        return res.json({
            description: desc,
            mode: 'mock_context_aware'
        });
    }

    // REAL AI MODE
    try {
        const systemPrompt = `Eres un experto redactor gastronómico (copywriter) para menús móviles.
        
        REGLAS ESTRICTAS:
        1. Contexto: El producto es de tipo "${type.toUpperCase()}". Adaptate a ello.
        2. Longitud: Máximo 2 oraciones cortas.
        3. Tono: Vendedor pero honesto. Nada de poesía barata.
        4. PROHIBIDO: No uses "Delicioso plato de", "Ingredientes frescos", "Experiencia culinaria".
        
        PAUTAS POR TIPO:
        - Si es BEBIDA: Menciona temperatura (helada/fría), volumen aprox si aplica, y sensación (refrescante/digestiva).
        - Si es COMIDA: Menciona método de cocción (wok/parrilla/horno) y perfil de sabor (ahumado/jugoso/picante).
        - Si es POSTRE: Menciona textura (cremoso/esponjoso/crujiente) y nivel de dulzor.
        
        Genera una descripción única para vender el producto: "${productName}".`;

        const completion = await openai.chat.completions.create({
            messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: productName }
            ],
            model: "gpt-3.5-turbo",
            max_tokens: 60,
            temperature: 0.7
        });

        res.json({
            description: completion.choices[0].message.content,
            mode: 'ai_context_aware'
        });
    } catch (error) {
        console.error("OpenAI Error:", error);
        res.status(500).json({ error: "Error generating description" });
    }
});

// Image Upload
app.post('/api/upload', upload.single('image'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });

    try {
        // Convert to WebP and resize in memory
        const buffer = await sharp(req.file.buffer)
            .resize({ width: 300, withoutEnlargement: true })
            .webp({ quality: 60 })
            .toBuffer();

        const base64Data = `data:image/webp;base64,${buffer.toString('base64')}`;

        res.json({ url: base64Data });
    } catch (error) {
        console.error("Upload/Processing Error:", error);
        res.status(500).json({ error: "Error processing upload" });
    }
});


// 5. Orders (Comandas)
app.get('/api/orders', async (req, res) => {
    // For Kitchen: Fetch active orders
    const { status } = req.query;
    const tenantId = getTenantId(req);
    const where = status 
        ? { estado: status, restauranteId: tenantId } 
        : { estado: { in: ['enviada', 'preparando', 'lista'] }, restauranteId: tenantId };

    const orders = await prisma.comanda.findMany({
        where,
        include: {
            mesa: true,
            detalles: {
                include: {
                    plato: true,
                    cocinero: true // Include cook info
                }
            }
        },
        orderBy: { fecha: 'asc' }
    });

    // Hotfix: Manually fetch 'comensales' since Prisma Client is outdated
    for (const order of orders) {
        try {
            const raw = await prisma.$queryRawUnsafe(`SELECT comensales FROM "Comanda" WHERE id = ${order.id}`);
            if (raw[0]) order.comensales = raw[0].comensales;
        } catch (e) {
            console.error("Error fetching comensales raw:", e.message);
        }
    }

    res.json(orders);
});

// 5.1 Tables Endpoint (Modified for Comensales)
app.get('/api/tables', async (req, res) => {
    try {
        const { estado } = req.query;
        const tenantId = getTenantId(req);
        const where = { restauranteId: tenantId };
        if (estado) {
            where.estado = estado;
        }

        const tableSelect = {
            id: true,
            numero: true,
            capacidad: true,
            estado: true,
            posX: true,
            posY: true,
            forma: true,
            mesaPadreId: true,
            mesasHijas: {
                select: {
                    id: true,
                    numero: true,
                    capacidad: true,
                    estado: true
                }
            },
            comandas: {
                where: { estado: { notIn: ['cerrada', 'anulada'] } },
                take: 1,
                orderBy: { id: 'desc' },
                select: {
                    id: true,
                    estado: true,
                    comensales: true,
                    fecha: true,
                    usuario: {
                        select: { id: true, nombre: true, rol: true }
                    },
                    detalles: {
                        where: { estado: { notIn: ['anulado'] } },
                        select: {
                            id: true,
                            comandaId: true,
                            platoId: true,
                            cantidad: true,
                            estado: true,
                            observacion: true,
                            cocinero: {
                                select: { nombre: true }
                            },
                            plato: {
                                select: {
                                    id: true,
                                    nombre: true,
                                    precio: true,
                                    categoria: { select: { enviarCocina: true } }
                                }
                            }
                        }
                    }
                }
            }
        };

        let tables = await prisma.mesa.findMany({
            where,
            orderBy: { numero: 'asc' },
            select: tableSelect
        });

        // Si el restaurante aún no tiene mesas registradas, aprovisionar automáticamente las 15 mesas del salón
        if (tables.length === 0 && !estado) {
            const count = await prisma.mesa.count({ where: { restauranteId: tenantId } });
            if (count === 0) {
                const defaultPositions = [
                    { numero: '1', capacidad: 2, posX: 15, posY: 25 },
                    { numero: '2', capacidad: 2, posX: 32, posY: 25 },
                    { numero: '3', capacidad: 2, posX: 50, posY: 25 },
                    { numero: '4', capacidad: 2, posX: 68, posY: 25 },
                    { numero: '5', capacidad: 4, posX: 85, posY: 25 },
                    { numero: '6', capacidad: 4, posX: 15, posY: 50 },
                    { numero: '7', capacidad: 4, posX: 32, posY: 50 },
                    { numero: '8', capacidad: 4, posX: 50, posY: 50 },
                    { numero: '9', capacidad: 4, posX: 68, posY: 50 },
                    { numero: '10', capacidad: 4, posX: 85, posY: 50 },
                    { numero: '11', capacidad: 4, posX: 15, posY: 75 },
                    { numero: '12', capacidad: 4, posX: 32, posY: 75 },
                    { numero: '13', capacidad: 4, posX: 50, posY: 75 },
                    { numero: '14', capacidad: 4, posX: 68, posY: 75 },
                    { numero: '15', capacidad: 4, posX: 85, posY: 75 }
                ];
                await prisma.mesa.createMany({
                    data: defaultPositions.map(p => ({
                        numero: p.numero,
                        capacidad: p.capacidad,
                        posX: p.posX,
                        posY: p.posY,
                        estado: 'libre',
                        restauranteId: tenantId
                    }))
                });
                tables = await prisma.mesa.findMany({
                    where,
                    orderBy: { numero: 'asc' },
                    select: tableSelect
                });
            }
        }

        // Auto-heal ghost occupied tables (mesas marcadas ocupadas sin ninguna comanda activa)
        const ghostTablesToFree = [];
        const sanitizedTables = tables.map(t => {
            const hasActiveOrder = t.comandas && t.comandas.length > 0;
            const isDaughter = t.mesaPadreId !== null;
            if (t.estado === 'ocupada' && !hasActiveOrder && !isDaughter) {
                ghostTablesToFree.push(t.id);
                return { ...t, estado: 'libre', comandas: [] };
            }
            return t;
        });

        if (ghostTablesToFree.length > 0) {
            prisma.mesa.updateMany({
                where: { id: { in: ghostTablesToFree } },
                data: { estado: 'libre' }
            }).catch(err => console.error("Error auto-freeing ghost tables:", err));
        }

        res.json(sanitizedTables);
    } catch (error) {
        console.error('❌ Error en /api/tables:', error);
        res.status(500).json({ error: error.message });
    }
});

// Collision check helper function on the server side
function checkCollisionServer(tableId, targetPosX, targetPosY, allTables) {
    const table = allTables.find(t => t.id === tableId);
    if (!table) return false;
    
    // Width and height remain 8.33% and 11.76% (100px x 100px)
    const widthPct = 8.33;
    const heightPct = 11.76;
    
    const rect1 = {
        left: targetPosX - widthPct / 2,
        right: targetPosX + widthPct / 2,
        top: targetPosY - heightPct / 2,
        bottom: targetPosY + heightPct / 2
    };

    for (const other of allTables) {
        if (other.id === tableId) continue;
        if (other.mesaPadreId === table.id || table.mesaPadreId === other.id) continue;
        
        const otherWidthPct = 8.33;
        const otherHeightPct = 11.76;
        
        const otherPosX = other.posX ?? 15;
        const otherPosY = other.posY ?? 25;
        
        const rect2 = {
            left: otherPosX - otherWidthPct / 2,
            right: otherPosX + otherWidthPct / 2,
            top: otherPosY - otherHeightPct / 2,
            bottom: otherPosY + otherHeightPct / 2
        };
        
        const overlapX = rect1.left < rect2.right && rect1.right > rect2.left;
        const overlapY = rect1.top < rect2.bottom && rect1.bottom > rect2.top;
        
        if (overlapX && overlapY) {
            return true;
        }
    }
    return false;
}

// GET /api/config/tables-edit-mode
app.get('/api/config/tables-edit-mode', async (req, res) => {
    try {
        let config = await prisma.configuracion.findUnique({ where: { clave: 'tables_edit_mode' } });
        if (!config) {
            config = await prisma.configuracion.create({ data: { clave: 'tables_edit_mode', valor: 'false' } });
        }
        res.json({ enabled: config.valor === 'true' });
    } catch (e) {
        console.error("Error reading edit mode config:", e);
        res.json({ enabled: false });
    }
});

// POST /api/config/tables-edit-mode
app.post('/api/config/tables-edit-mode', async (req, res) => {
    const { enabled } = req.body;
    try {
        const config = await prisma.configuracion.upsert({
            where: { clave: 'tables_edit_mode' },
            update: { valor: String(enabled) },
            create: { clave: 'tables_edit_mode', valor: String(enabled) }
        });
        res.json({ success: true, enabled: config.valor === 'true' });
    } catch (e) {
        console.error("Error updating edit mode config:", e);
        res.status(500).json({ error: e.message });
    }
});

// POST /api/tables/positions (Batch update table positions)
app.post('/api/tables/positions', async (req, res) => {
    const { positions } = req.body;
    try {
        const tenantId = getTenantId(req);
        if (!Array.isArray(positions)) {
            return res.status(400).json({ error: "positions must be an array" });
        }

        const allTables = await prisma.mesa.findMany({
            where: { restauranteId: tenantId },
            include: { mesasHijas: true }
        });

        const tempTables = allTables.map(t => {
            const update = positions.find(p => p.id === t.id);
            if (update) {
                return { ...t, posX: parseFloat(update.posX), posY: parseFloat(update.posY) };
            }
            return t;
        });

        for (const update of positions) {
            const tableId = parseInt(update.id);
            const posX = parseFloat(update.posX);
            const posY = parseFloat(update.posY);

            const collides = checkCollisionServer(tableId, posX, posY, tempTables);
            if (collides) {
                const tbl = allTables.find(t => t.id === tableId);
                return res.status(400).json({ error: `La Mesa ${tbl ? tbl.numero : tableId} colisiona en su nueva posición.` });
            }
        }

        await prisma.$transaction(
            positions.map(p => prisma.mesa.update({
                where: { id: parseInt(p.id) },
                data: { posX: parseFloat(p.posX), posY: parseFloat(p.posY) }
            }))
        );

        res.json({ success: true });
    } catch (error) {
        console.error("Error saving positions in bulk:", error);
        res.status(500).json({ error: error.message });
    }
});

// POST /api/tables/merge
app.post('/api/tables/merge', async (req, res) => {
    const { mesaPadreId, mesaHijaId } = req.body;
    try {
        const tenantId = getTenantId(req);
        const padreId = parseInt(mesaPadreId);
        const hijaId = parseInt(mesaHijaId);

        if (padreId === hijaId) {
            return res.status(400).json({ error: "No se puede unir una mesa consigo misma" });
        }

        const padre = await prisma.mesa.findUnique({
            where: { id: padreId },
            include: { comandas: { where: { estado: { notIn: ['cerrada', 'anulada'] } } } }
        });
        const hija = await prisma.mesa.findUnique({ where: { id: hijaId } });

        if (!padre) return res.status(404).json({ error: "Mesa padre no encontrada" });
        if (!hija) return res.status(404).json({ error: "Mesa hija no encontrada" });

        if (padre.restauranteId !== tenantId || hija.restauranteId !== tenantId) {
            return res.status(403).json({ error: "Operación denegada: Las mesas no pertenecen a este local." });
        }

        // 1. La mesa padre debe estar 'libre' o 'ocupada' (no 'cerrada' o restringida)
        // 2. La mesa hija debe estar 'libre'
        if (hija.estado !== 'libre') {
            return res.status(400).json({ error: "La mesa hija debe estar libre" });
        }
        // 3. La mesa hija NO debe tener ya un mesaPadreId (no se permiten cadenas)
        if (hija.mesaPadreId !== null) {
            return res.status(400).json({ error: "La mesa hija ya está unida a otra mesa" });
        }
        // 4. Una mesa padre no puede ser hija de otra (mesaPadreId === null)
        if (padre.mesaPadreId !== null) {
            return res.status(400).json({ error: "Una mesa hija no puede ser padre de otra" });
        }

        // Acción: actualizar mesaHija.mesaPadreId = mesaPadreId, mesaHija.estado = padre.estado
        const updatedHija = await prisma.mesa.update({
            where: { id: hijaId },
            data: { mesaPadreId: padreId, estado: padre.estado }
        });

        res.json({ success: true, hija: updatedHija });
    } catch (error) {
        console.error("Error merging tables:", error);
        res.status(500).json({ error: error.message });
    }
});

// POST /api/tables/unmerge
app.post('/api/tables/unmerge', async (req, res) => {
    const { mesaHijaId } = req.body;
    try {
        const tenantId = getTenantId(req);
        const hijaId = parseInt(mesaHijaId);
        const hija = await prisma.mesa.findUnique({ where: { id: hijaId } });
        if (!hija) return res.status(404).json({ error: "Mesa hija no encontrada" });
        if (hija.restauranteId !== tenantId) {
            return res.status(403).json({ error: "Operación denegada: La mesa no pertenece a este local." });
        }
        if (!hija.mesaPadreId) return res.status(400).json({ error: "La mesa no está unida a ninguna mesa padre" });

        const padre = await prisma.mesa.findUnique({
            where: { id: hija.mesaPadreId },
            include: { comandas: { where: { estado: { notIn: ['cerrada', 'anulada'] } } } }
        });

        // Solo permitir si la mesa padre sigue con comanda activa (para no dejar inconsistencias)
        // O si ambas están libres
        if (padre && padre.estado === 'ocupada' && padre.comandas.length === 0) {
            return res.status(400).json({ error: "Solo se puede separar si la mesa padre sigue con comanda activa o ambas están libres" });
        }

        // Acción: actualizar mesaHija.mesaPadreId = null, mesaHija.estado = 'libre'
        const updatedHija = await prisma.mesa.update({
            where: { id: hijaId },
            data: { mesaPadreId: null, estado: 'libre' }
        });

        res.json({ success: true, hija: updatedHija });
    } catch (error) {
        console.error("Error unmerging tables:", error);
        res.status(500).json({ error: error.message });
    }
});

// Kitchen Queue Endpoint (Item-based)
app.get('/api/kitchen/queue', async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        const tenantId = getTenantId(req);
        const queue = await prisma.detalleComanda.findMany({
            where: {
                estado: { notIn: ['entregado', 'anulado'] }, // Show everything not yet delivered or cancelled
                comanda: { 
                    estado: { notIn: ['cerrada', 'anulada'] },
                    restauranteId: tenantId
                }, // Only active orders of this tenant
                plato: {
                    categoria: { enviarCocina: true } // FILTER: Only Kitchen Categories
                }
            },
            select: {
                id: true,
                cantidad: true,
                estado: true,
                observacion: true,
                fechaCreacion: true,
                cocineroId: true,
                plato: {
                    select: {
                        id: true,
                        nombre: true,
                        categoriaId: true
                    }
                },
                comanda: {
                    select: {
                        id: true,
                        fecha: true,
                        estado: true,
                        numeroComanda: true,
                        mesa: {
                            select: {
                                id: true,
                                numero: true,
                                mesasHijas: {
                                    select: { id: true, numero: true }
                                }
                            }
                        }
                    }
                },
                cocinero: {
                    select: { id: true, nombre: true }
                }
            },
            orderBy: { id: 'asc' } // FIFO
        });
        res.json(queue);
    } catch (error) {
        console.error('❌ Error en /api/kitchen/queue:', error);
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/orders', async (req, res) => {
    const tenantId = getTenantId(req);
    // Validar estado de caja antes de permitir comandas
    const cajaActiva = await prisma.arqueo.findFirst({
        where: { restauranteId: tenantId, estado: 'abierto' }
    });

    if (!cajaActiva) {
        return res.status(400).json({ error: "Operación denegada. Se requiere la apertura de caja para iniciar comandas." });
    }

    const { mesaId, usuarioId, detalles } = req.body;
    const parsedMesaId = parseInt(mesaId);
    const parsedUsuarioId = parseInt(usuarioId);

    // Hotfix: Check if there are MULTIPLE active orders due to desyncs
    const activeOrders = await prisma.comanda.findMany({
        where: { 
            mesaId: parsedMesaId, 
            estado: { notIn: ['cerrada', 'anulada'] },
            restauranteId: tenantId 
        },
        orderBy: { id: 'desc' } // Newest first
    });

    let order = activeOrders.length > 0 ? activeOrders[0] : null;

    // Self-heal: If there are older orphaned orders on this table, anulate them in batch
    if (activeOrders.length > 1) {
        const orphanIds = activeOrders.slice(1).map(o => o.id);
        await prisma.comanda.updateMany({
            where: { id: { in: orphanIds } },
            data: { estado: 'anulada' }
        });
        console.log(`Auto-Healed: Cancelled ${orphanIds.length} orphaned comandas on Mesa ${parsedMesaId}`);
    }

    if (!order) {
        const [maxOrder, totalOrdersCount] = await Promise.all([
            prisma.comanda.findFirst({
                where: { restauranteId: tenantId, numeroComanda: { not: null } },
                orderBy: { numeroComanda: 'desc' },
                select: { numeroComanda: true }
            }),
            prisma.comanda.count({ where: { restauranteId: tenantId } })
        ]);

        const nextNumeroComanda = Math.max(
            maxOrder?.numeroComanda || 0,
            totalOrdersCount
        ) + 1;

        order = await prisma.comanda.create({
            data: {
                mesaId: parsedMesaId,
                usuarioId: parsedUsuarioId,
                estado: 'enviada',
                comensales: parseInt(req.body.comensales || 1),
                restauranteId: tenantId,
                numeroComanda: nextNumeroComanda,
                detalles: {
                    create: detalles.map(d => ({
                        platoId: d.platoId,
                        cantidad: d.cantidad,
                        estado: 'pendiente',
                        observacion: d.observacion || null
                    }))
                }
            },
            include: { detalles: true }
        });

        // Actualizar estado de mesa principal y mesas hijas en paralelo
        await Promise.all([
            prisma.mesa.update({
                where: { id: parsedMesaId },
                data: { estado: 'ocupada' }
            }),
            prisma.mesa.updateMany({
                where: { mesaPadreId: parsedMesaId },
                data: { estado: 'ocupada' }
            })
        ]);
    } else {
        // Actualizar estado de mesa principal y mesas hijas en paralelo
        await Promise.all([
            prisma.mesa.update({
                where: { id: parsedMesaId },
                data: { estado: 'ocupada' }
            }),
            prisma.mesa.updateMany({
                where: { mesaPadreId: parsedMesaId },
                data: { estado: 'ocupada' }
            })
        ]);

        // Procesar detalles concurrentemente
        await Promise.all(detalles.map(async (d) => {
            let existingDetail = null;
            if (!d.observacion) {
                existingDetail = await prisma.detalleComanda.findFirst({
                    where: {
                        comandaId: order.id,
                        platoId: d.platoId,
                        estado: 'pendiente',
                        observacion: null
                    }
                });
            }

            if (existingDetail) {
                return prisma.detalleComanda.update({
                    where: { id: existingDetail.id },
                    data: { cantidad: existingDetail.cantidad + d.cantidad }
                });
            } else {
                return prisma.detalleComanda.create({
                    data: {
                        comandaId: order.id,
                        platoId: d.platoId,
                        cantidad: d.cantidad,
                        estado: 'pendiente',
                        observacion: d.observacion || null
                    }
                });
            }
        }));
    }

    res.json(order);
});

// Transfer Table Endpoint
app.post('/api/tables/transfer', async (req, res) => {
    const { fromTableId, toTableId } = req.body;

    try {
        const toTable = await prisma.mesa.findUnique({ where: { id: parseInt(toTableId) } });
        if (toTable.estado !== 'libre') {
            return res.status(400).json({ error: 'La mesa de destino debe estar libre.' });
        }

        // Find ALL active comandas for source table (including ghosts)
        const activeComandas = await prisma.comanda.findMany({
            where: { mesaId: parseInt(fromTableId), estado: { in: ['pendiente', 'enviada', 'preparando', 'lista', 'entregada'] } } // Any active state
        });

        if (activeComandas.length === 0) {
            return res.status(400).json({ error: 'Mesa de origen sin pedido activo.' });
        }

        // Prepare updates for all active comandas
        const updates = activeComandas.map(comanda =>
            prisma.comanda.update({
                where: { id: comanda.id },
                data: { mesaId: parseInt(toTableId) }
            })
        );

        // Transaction: Update Comandas -> Update Old Table -> Update New Table -> Unmerge old daughters
        await prisma.$transaction([
            ...updates,
            prisma.mesa.update({
                where: { id: parseInt(fromTableId) },
                data: { estado: 'libre' }
            }),
            prisma.mesa.update({
                where: { id: parseInt(toTableId) },
                data: { estado: 'ocupada' }
            }),
            prisma.mesa.updateMany({
                where: { mesaPadreId: parseInt(fromTableId) },
                data: { mesaPadreId: null, estado: 'libre' }
            })
        ]);

        res.json({ message: 'Traslado exitoso' });
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: e.message });
    }
});

app.put('/api/orders/:id/status', async (req, res) => {
    const { id } = req.params;
    const { estado } = req.body;
    const order = await prisma.comanda.update({
        where: { id: parseInt(id) },
        data: { estado }
    });
    res.json(order);
});

// Update comensales count for an active order
app.put('/api/orders/:id/comensales', async (req, res) => {
    const { id } = req.params;
    const { comensales } = req.body;
    try {
        const orderId = parseInt(id);
        const updatedOrder = await prisma.comanda.update({
            where: { id: orderId },
            data: { comensales: parseInt(comensales) }
        });
        res.json({ success: true, order: updatedOrder });
    } catch (e) {
        console.error("Error updating comensales count:", e);
        res.status(500).json({ error: e.message });
    }
});

// Update specific order detail (Status or Quantity)
app.put('/api/orders/details/:id', async (req, res) => {
    const { id } = req.params;
    const { estado, cantidad, cocineroId } = req.body;

    // Prepare data object dynamically
    const data = {};
    if (estado) {
        data.estado = estado;
        // Timestamp Logic
        if (estado === 'preparando') data.fechaPreparacion = new Date();
        if (estado === 'listo') data.fechaListo = new Date();
    }
    if (cantidad) data.cantidad = parseInt(cantidad);
    if (cocineroId) data.cocineroId = parseInt(cocineroId);

    try {
        const detail = await prisma.detalleComanda.update({
            where: { id: parseInt(id) },
            data,
            include: { cocinero: true } // Return cook info
        });
        res.json(detail);
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

// List cashier sessions (arqueos) that started, ended, or were active within a given date or date range (YYYY-MM-DD local time)
app.get('/api/staff/stats/sessions', async (req, res) => {
    const { date, startDate, endDate } = req.query; // Expect YYYY-MM-DD or range
    const startStr = startDate || date;
    const endStr = endDate || date;
    if (!startStr) return res.status(400).json({ error: "Date or startDate is required" });

    try {
        const tenantId = getTenantId(req);
        // Convert YYYY-MM-DD to local Peru Time range (UTC-5)
        const start = new Date(`${startStr}T00:00:00.000-05:00`);
        const end = new Date(`${endStr}T23:59:59.999-05:00`);

        const arqueos = await prisma.arqueo.findMany({
            where: {
                restauranteId: tenantId,
                OR: [
                    { fechaInicio: { gte: start, lte: end } },
                    { fechaFin: { gte: start, lte: end } },
                    {
                        AND: [
                            { fechaInicio: { lte: end } },
                            { OR: [{ fechaFin: { gte: start } }, { fechaFin: null }] }
                        ]
                    }
                ]
            },
            orderBy: { id: 'desc' }
        });

        const arqueosWithUsers = await Promise.all(arqueos.map(async (arq) => {
            const userObj = await prisma.user.findUnique({
                where: { id: arq.usuarioId },
                select: { nombre: true }
            });

            // Calculate total ventas and pedidos for this session
            const comandas = await prisma.comanda.findMany({
                where: {
                    estado: 'cerrada',
                    restauranteId: tenantId,
                    fecha: {
                        gte: arq.fechaInicio,
                        lte: arq.fechaFin || new Date()
                    }
                },
                include: {
                    detalles: {
                        include: { plato: true }
                    }
                }
            });

            const totalVentas = comandas.reduce((acc, c) => {
                const cmdTotal = (c.detalles || []).reduce((sum, d) => {
                    const price = d.plato ? d.plato.precio : (d.precio || 0);
                    return sum + (price * d.cantidad);
                }, 0);
                return acc + cmdTotal;
            }, 0);

            return {
                ...arq,
                numeroSesion: arq.numeroSesion != null ? arq.numeroSesion : arq.id,
                usuario: userObj ? { nombre: userObj.nombre } : { nombre: 'Hector' },
                totalVentas: parseFloat(totalVentas.toFixed(2)),
                pedidosCount: comandas.length
            };
        }));

        res.json(arqueosWithUsers);
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: "Error fetching cashier sessions" });
    }
});

// Staff Stats Endpoint
app.get('/api/staff/stats', async (req, res) => {
    const { date, arqueoId } = req.query;
    try {
        const tenantId = getTenantId(req);
        let arqueo = null;

        if (arqueoId) {
            // Buscar por arqueoId directo
            arqueo = await prisma.arqueo.findUnique({
                where: { id: parseInt(arqueoId) }
            });
            if (!arqueo || arqueo.restauranteId !== tenantId) {
                return res.json({ arqueo: null, waiters: [], cooks: [], comandas: [], requiresSessionSelection: false });
            }
        } else if (date) {
            // Buscar arqueos que iniciaron en esa fecha (Peru Time UTC-5)
            const start = new Date(`${date}T00:00:00.000-05:00`);
            const end = new Date(`${date}T23:59:59.999-05:00`);

            const arqueos = await prisma.arqueo.findMany({
                where: {
                    restauranteId: tenantId,
                    OR: [
                        { fechaInicio: { gte: start, lte: end } },
                        { fechaFin: { gte: start, lte: end } }
                    ]
                },
                orderBy: { id: 'asc' }
            });

            if (arqueos.length === 0) {
                // Si no hay sesiones de caja registradas hoy, usar el día calendario completo como rango de fechas
                arqueo = {
                    fechaInicio: start,
                    fechaFin: end
                };
            } else if (arqueos.length === 1) {
                arqueo = arqueos[0];
            } else {
                // Múltiples sesiones en el mismo día: requiere selección
                return res.json({ arqueo: null, waiters: [], cooks: [], comandas: [], requiresSessionSelection: true });
            }
        } else {
            // Default: hoy
            const todayStr = new Date().toISOString().split('T')[0];
            const start = new Date(`${todayStr}T00:00:00.000-05:00`);
            const end = new Date(`${todayStr}T23:59:59.999-05:00`);
            arqueo = {
                fechaInicio: start,
                fechaFin: end
            };
        }

        // Determinar límites de tiempo de la sesión seleccionada
        const startDate = arqueo.fechaInicio;
        const endDate = arqueo.fechaFin || new Date();

        // 1. Obtener todas las comandas cobradas en el rango de la sesión (excluye anulaciones)
        const comandas = await prisma.comanda.findMany({
            where: {
                estado: 'cerrada',
                restauranteId: tenantId,
                fecha: {
                    gte: startDate,
                    lte: endDate
                }
            },
            include: {
                detalles: {
                    include: {
                        plato: {
                            include: { receta: true }
                        },
                        cocinero: true
                    }
                },
                usuario: true,
                mesa: true
            },
            orderBy: { fecha: 'asc' }
        });

        // 2. Consolidar mozos
        const waiters = await prisma.user.findMany({
            where: { 
                rol: { in: ['mozo', 'admin', 'waiter', 'camarero'] },
                restauranteId: tenantId
            }
        });

        const waiterStats = waiters.map(w => {
            const waiterComandas = comandas.filter(c => c.usuarioId === w.id);
            const totalTables = waiterComandas.length;
            const totalSales = waiterComandas.reduce((acc, c) => {
                const orderTotal = (c.detalles || []).reduce((sum, d) => sum + ((d.plato ? d.plato.precio : (d.precio || 0)) * d.cantidad), 0);
                return acc + orderTotal;
            }, 0);

            return {
                id: w.id,
                nombre: w.nombre,
                rol: w.rol,
                foto: w.foto,
                totalTables,
                totalSales
            };
        });

        // 3. Consolidar cocineros
        const details = await prisma.detalleComanda.findMany({
            where: {
                estado: { in: ['listo', 'entregado'] },
                comanda: {
                    estado: 'cerrada',
                    restauranteId: tenantId,
                    fecha: {
                        gte: startDate,
                        lte: endDate
                    }
                }
            },
            include: {
                cocinero: true
            }
        });

        const cooks = await prisma.user.findMany({
            where: {
                rol: { in: ['cocina', 'admin', 'cocinero', 'chef', 'cocina_admin'] },
                restauranteId: tenantId
            }
        });

        const cookStats = cooks.map(c => {
            const cookDetails = details.filter(d => d.cocineroId === c.id);
            const totalDishes = cookDetails.length;

            // Calcular tiempo promedio
            let totalTimeMs = 0;
            let countTime = 0;

            cookDetails.forEach(d => {
                if (d.fechaPreparacion && d.fechaListo) {
                    const start = new Date(d.fechaPreparacion);
                    const end = new Date(d.fechaListo);
                    const diff = end - start;
                    if (diff > 0) {
                        totalTimeMs += diff;
                        countTime++;
                    }
                }
            });

            const avgTimeMin = countTime > 0 ? (totalTimeMs / countTime / 60000) : 0;

            return {
                id: c.id,
                nombre: c.nombre,
                rol: c.rol,
                foto: c.foto,
                totalDishes,
                avgTimeMin
            };
        });

        // 4. Obtener todos los movimientos de insumos asociados al periodo
        const movimientosInsumo = await prisma.movimientoInsumo.findMany({
            where: {
                insumo: { restauranteId: tenantId },
                fecha: {
                    gte: startDate,
                    lte: endDate
                },
                tipoMovimiento: 'VENTA'
            },
            select: {
                id: true,
                insumoId: true,
                cantidad: true,
                motivo: true,
                fecha: true
            }
        });

        res.json({
            arqueo: {
                id: arqueo.id,
                numeroSesion: arqueo.numeroSesion != null ? arqueo.numeroSesion : arqueo.id,
                fechaInicio: arqueo.fechaInicio,
                fechaFin: arqueo.fechaFin,
                estado: arqueo.estado,
                montoInicial: arqueo.montoInicial
            },
            waiters: waiterStats,
            cooks: cookStats,
            comandas: comandas.map((c, idx) => ({
                id: c.id,
                numeroComanda: c.numeroComanda != null ? c.numeroComanda : (idx + 1),
                fecha: c.fecha,
                estado: c.estado,
                usuarioId: c.usuarioId,
                usuarioNombre: c.usuario ? c.usuario.nombre : 'Mesero',
                usuarioRol: c.usuario ? c.usuario.rol : 'mozo',
                mesaId: c.mesaId,
                mesaNum: c.mesa ? c.mesa.numero : 'Mesa',
                propina: c.propina || 0,
                total: (c.detalles || []).reduce((sum, d) => sum + ((d.plato ? d.plato.precio : (d.precio || 0)) * d.cantidad), 0),
                detalles: (c.detalles || []).map(d => ({
                    id: d.id,
                    platoId: d.platoId,
                    descripcion: d.plato ? d.plato.nombre : (d.descripcion || 'Producto'),
                    cantidad: d.cantidad,
                    precio: d.plato ? d.plato.precio : (d.precio || 0),
                    cocineroId: d.cocineroId,
                    cocineroNombre: d.cocinero ? d.cocinero.nombre : null,
                    estado: d.estado,
                    fechaPreparacion: d.fechaPreparacion,
                    fechaListo: d.fechaListo,
                    recetaCount: d.plato.receta ? d.plato.receta.length : 0
                }))
            })),
            movimientosInsumo,
            requiresSessionSelection: false
        });

    } catch (e) {
        console.error(e);
        res.status(500).json({ error: "Error fetching staff stats" });
    }
});

// HARD DELETE DAY (For "Limpiar Jornada")
app.delete('/api/staff/stats/daily', async (req, res) => {
    const { date } = req.query; // Expect YYYY-MM-DD
    if (!date) return res.status(400).json({ error: "Date is required" });

    try {
        // UTC-5 Range for delete
        const start = new Date(`${date}T00:00:00.000-05:00`);
        const end = new Date(`${date}T23:59:59.999-05:00`);

        // 1. Delete Details first (Cascade typically handles this but explicit is safer for logic)
        // Find IDs first? Or deleteMany with relation filter?
        // SQLite/Prisma CASCADE: If configured in schema, deleting Comanda deletes Details.
        // Let's assume standard cascading or do it manually.

        // Delete Comandas in range
        const deleteComandas = await prisma.comanda.deleteMany({
            where: {
                fecha: {
                    gte: start,
                    lte: end
                }
            }
        });

        res.json({ message: `Jornada limpiada. ${deleteComandas.count} comandas eliminadas físicamente.` });

    } catch (e) {
        console.error("Error wiping day:", e);
        res.status(500).json({ error: "Error eliminando datos del día: " + e.message });
    }
});

// Delete specific order detail (with auto-liberation)
app.delete('/api/orders/details/:id', async (req, res) => {
    const { id } = req.params;
    try {
        const detail = await prisma.detalleComanda.findUnique({
            where: { id: parseInt(id) }
        });

        if (!detail) {
            return res.status(404).json({ error: "Detalle no encontrado" });
        }

        await prisma.detalleComanda.update({
            where: { id: parseInt(id) },
            data: { estado: 'anulado' }
        });

        // AUTO-LIBERATION LOGIC
        const remainingDetails = await prisma.detalleComanda.count({
            where: { comandaId: detail.comandaId, estado: { notIn: ['anulado'] } }
        });

        if (remainingDetails === 0) {
            const comanda = await prisma.comanda.findUnique({
                where: { id: detail.comandaId }
            });
            if (comanda) {
                await prisma.comanda.update({
                    where: { id: comanda.id },
                    data: { estado: 'anulada' }
                });
                await prisma.mesa.update({
                    where: { id: comanda.mesaId },
                    data: { estado: 'libre' }
                });
            }
        }

        res.json({ success: true, remaining: remainingDetails, message: remainingDetails === 0 ? "Comanda vacía: Mesa liberada." : "Item eliminado." });
    } catch (e) {
        console.error("Error deleting item:", e);
        res.status(500).json({ error: e.message });
    }
});

// ANULAR COMANDA COMPLETAMENTE (CORREGIDO)
app.put('/api/orders/:id/cancel', async (req, res) => {
    const { id } = req.params;
    const { usuarioResponsable, motivo, usuarioId } = req.body;

    try {
        const orderId = parseInt(id);

        // 1. Obtener la comanda actual con sus detalles e insumos
        const comanda = await prisma.comanda.findUnique({
            where: { id: orderId },
            include: {
                detalles: {
                    include: { plato: true }
                },
                mesa: true
            }
        });

        if (!comanda) return res.status(404).json({ error: "Comanda no encontrada" });
        if (comanda.estado === 'cerrada') return res.status(400).json({ error: "No se puede anular una comanda ya pagada/cerrada." });

        const totalAnulado = comanda.detalles.reduce((sum, d) => sum + (d.cantidad * d.plato.precio), 0);

        // 2. Transacción atómica para asegurar consistencia
        const result = await prisma.$transaction(async (tx) => {

            // Registro blindado en Auditoría de Cancelados sin interferir con las llaves primarias
            const log = await tx.pedidoCancelado.create({
                data: {
                    comandaId: parseInt(comanda.id),
                    mesa: String(comanda.mesa.numero),
                    usuarioResponsable: String(usuarioResponsable || "Mozo/Admin"),
                    motivo: String(motivo || "Anulación directa"),
                    totalAnulado: parseFloat(totalAnulado)
                }
            });

            // Actualizar estado de la Comanda principal a 'anulada'
            await tx.comanda.update({
                where: { id: comanda.id },
                data: { estado: 'anulada' }
            });

            // Liberar la mesa para el salón
            await tx.mesa.update({
                where: { id: comanda.mesaId },
                data: { estado: 'libre' }
            });

            // Liberar automáticamente todas las mesas hijas
            await tx.mesa.updateMany({
                where: { mesaPadreId: comanda.mesaId },
                data: { mesaPadreId: null, estado: 'libre' }
            });

            // Procesar descarte de insumos y mermas por plato
            for (const detalle of comanda.detalles) {
                let isMerma = false;

                if (detalle.estado === 'preparando' && detalle.fechaPreparacion) {
                    const diffMins = (new Date() - new Date(detalle.fechaPreparacion)) / 60000;
                    if (diffMins >= 10) isMerma = true;
                } else if (detalle.estado === 'listo' || detalle.estado === 'entregada') {
                    isMerma = true;
                }

                if (isMerma) {
                    const receta = await tx.recetaInsumo.findMany({
                        where: { platoId: detalle.platoId }
                    });

                    for (const ingrediente of receta) {
                        const cantidadConsumida = ingrediente.cantidad * detalle.cantidad;
                        const insu = await tx.insumo.findUnique({ where: { id: ingrediente.insumoId } });

                        await tx.insumo.update({
                            where: { id: ingrediente.insumoId },
                            data: { stock: Number((insu.stock - cantidadConsumida).toFixed(2)) } // Evita problemas de precisión de flotantes
                        });

                        await tx.movimientoInsumo.create({
                            data: {
                                insumoId: ingrediente.insumoId,
                                tipoMovimiento: 'MERMA',
                                cantidad: cantidadConsumida,
                                motivo: `Anulación (>10m prep o listo). Motivo Mozo: ${motivo || 'N/A'}. Mesa: ${comanda.mesa.numero}`,
                                usuarioId: usuarioId ? parseInt(usuarioId) : 1
                            }
                        });
                    }
                }

                // Actualizar estado del detalle a 'anulado' de forma lógica
                await tx.detalleComanda.update({
                    where: { id: detalle.id },
                    data: { estado: 'anulado' }
                });
            }

            return log;
        });

        return res.status(200).json({ success: true, log: result });
    } catch (e) {
        console.error("Error cancelling order:", e);
        return res.status(500).json({ error: "Error interno al procesar la anulación: " + e.message });
    }
});



// --- FACTURACION ELECTRONICA SIMULADA ---
app.get('/api/facturacion/:type/:documento', async (req, res) => {
    const { type, documento } = req.params;
    const token = process.env.APISPERU_TOKEN;

    if (!token) {
        console.error('APISPERU_TOKEN no configurado en .env');
        return res.status(500).json({ success: false, error: 'Configuración de API no disponible' });
    }

    // Validar formato según tipo
    if (type === 'dni' && documento.length !== 8) {
        return res.status(400).json({ success: false, error: 'DNI debe tener 8 dígitos' });
    }
    if (type === 'ruc' && documento.length !== 11) {
        return res.status(400).json({ success: false, error: 'RUC debe tener 11 dígitos' });
    }

    const endpoint = type === 'ruc' ? 'ruc' : 'dni';
    const url = `https://dniruc.apisperu.com/api/v1/${endpoint}/${documento}?token=${token}`;

    try {
        const apiRes = await fetch(url);
        const data = await apiRes.json();

        console.log(`[APIsPERU] ${type.toUpperCase()} ${documento} -> status ${apiRes.status}`, data);

        if (!apiRes.ok || data.success === false) {
            return res.json({
                success: false,
                error: data.message || `No se encontró el ${type.toUpperCase()}`
            });
        }

        // Normalizar respuesta al formato que espera PaymentModal.jsx
        if (type === 'dni') {
            const nombreCompleto = `${data.nombres} ${data.apellidoPaterno} ${data.apellidoMaterno}`.trim();
            return res.json({
                success: true,
                razonSocial: nombreCompleto,
                direccion: '' // DNI no devuelve dirección en esta API
            });
        } else {
            return res.json({
                success: true,
                razonSocial: data.razonSocial,
                direccion: data.direccion || ''
            });
        }
    } catch (e) {
        console.error('[APIsPERU] Error de conexión:', e.message);
        return res.status(500).json({ success: false, error: 'Error al consultar APIsPERU' });
    }
});

const sendReceiptEmail = async (to, comanda, detalles) => {
    const from = process.env.EMAIL_FROM || 'onboarding@resend.dev';
    if (!process.env.RESEND_API_KEY) {
        console.log(`[EMAIL SIMULATOR] Enviando comprobante por correo a ${to}`);
        return;
    }
    
    // Format HTML representation of receipt
    let itemsHtml = '';
    detalles.forEach(d => {
        if (d.estado !== 'anulado') {
            itemsHtml += `
                <tr>
                    <td style="padding: 8px; border-bottom: 1px solid #eee;">${d.cantidad}x ${d.plato.nombre}</td>
                    <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: right;">S/. ${(d.plato.precio * d.cantidad).toFixed(2)}</td>
                </tr>
            `;
        }
    });
    
    const subtotal = detalles.reduce((sum, d) => d.estado !== 'anulado' ? sum + (d.plato.precio * d.cantidad) : sum, 0);
    const total = subtotal + parseFloat(comanda.propina || 0);

    const emailHtml = `
        <div style="font-family: sans-serif; max-width: 500px; margin: 0 auto; padding: 20px; border: 1px solid #ddd; border-radius: 8px; background-color: #ffffff; color: #333333;">
            <h2 style="text-align: center; color: #f97316; margin-bottom: 20px;">BÚNKER - COMPROBANTE</h2>
            <p>Estimado cliente, aquí tiene el detalle de su comprobante.</p>
            <p><strong>Comprobante:</strong> ${comanda.tipoComprobante.toUpperCase()}</p>
            ${comanda.documentoCliente ? `<p><strong>Documento:</strong> ${comanda.documentoCliente}</p>` : ''}
            ${comanda.razonSocial ? `<p><strong>Cliente:</strong> ${comanda.razonSocial}</p>` : ''}
            <table style="width: 100%; border-collapse: collapse; margin-top: 15px;">
                <thead>
                    <tr style="background-color: #f5f5f5;">
                        <th style="padding: 8px; text-align: left; border-bottom: 2px solid #ddd;">Producto</th>
                        <th style="padding: 8px; text-align: right; border-bottom: 2px solid #ddd;">Total</th>
                    </tr>
                </thead>
                <tbody>
                    ${itemsHtml}
                </tbody>
            </table>
            <div style="margin-top: 15px; border-top: 2px solid #ddd; padding-top: 10px;">
                <p style="margin: 4px 0; text-align: right;"><strong>Subtotal:</strong> S/. ${subtotal.toFixed(2)}</p>
                ${comanda.propina > 0 ? `<p style="margin: 4px 0; text-align: right;"><strong>Propina:</strong> S/. ${parseFloat(comanda.propina).toFixed(2)}</p>` : ''}
                <h3 style="margin: 4px 0; text-align: right; color: #22c55e;">Total: S/. ${total.toFixed(2)}</h3>
            </div>
            <p style="text-align: center; margin-top: 25px; font-size: 0.8em; color: #888;">Gracias por su preferencia • Búnker OS</p>
        </div>
    `;

    try {
        await axios.post('https://api.resend.com/emails', {
            from,
            to,
            subject: `Comprobante de Pago - Búnker (Mesa ${comanda.mesaId})`,
            html: emailHtml
        }, {
            headers: { 'Authorization': `Bearer ${process.env.RESEND_API_KEY}` }
        });
        return { sent: true };
    } catch (e) {
        const errDetail = e.response?.data || e.message;
        console.error("Error sending receipt email:", errDetail);
        return { sent: false, error: errDetail };
    }
};

// 6. Checkout (Updated)
app.post('/api/checkout/:mesaId', async (req, res) => {
    const { mesaId } = req.params;
    const { 
        paymentMethod, docType, totalReceived, tip, observation, email,
        tipoComprobante, documentoCliente, razonSocial, direccionFiscal 
    } = req.body;

    try {
        const activeOrders = await prisma.comanda.findMany({
            where: { mesaId: parseInt(mesaId), estado: { notIn: ['cerrada', 'anulada'] } },
            include: { detalles: { include: { plato: true } } },
            orderBy: { id: 'asc' }
        });

        if (activeOrders.length === 0)
            return res.status(404).json({ error: "No active order" });

        const order = activeOrders[0];
        const total = round2(order.detalles.reduce((sum, d) => sum + ((d.plato?.precio || 0) * (d.cantidad || 0)), 0));

        // Anular comandas fantasma
        if (activeOrders.length > 1) {
            await prisma.comanda.updateMany({
                where: { id: { in: activeOrders.slice(1).map(o => o.id) } },
                data: { estado: 'anulada' }
            });
        }

        // 1. Cerrar comanda
        const closedOrder = await prisma.comanda.update({
            where: { id: order.id },
            data: {
                estado: 'cerrada',
                metodoPago: paymentMethod || 'efectivo',
                tipoDocumento: docType || 'sin_comprobante',
                montoRecibido: parseFloat(totalReceived || 0),
                propina: parseFloat(tip || 0),
                observacion: observation || null,
                emailCliente: email || null,
                tipoComprobante: tipoComprobante || 'ticket',
                documentoCliente: documentoCliente || null,
                razonSocial: razonSocial || null,
                direccionFiscal: direccionFiscal || null
            }
        });

        // 2. Marcar detalles como entregados + liberar mesa (paralelo, no necesitan tx)
        await Promise.all([
            prisma.detalleComanda.updateMany({
                where: { comandaId: order.id, estado: { notIn: ['anulado'] } },
                data: { estado: 'entregado' }
            }),
            prisma.mesa.update({
                where: { id: parseInt(mesaId) },
                data: { estado: 'libre' }
            }),
            prisma.mesa.updateMany({
                where: { mesaPadreId: parseInt(mesaId) },
                data: { mesaPadreId: null, estado: 'libre' }
            })
        ]);

        // 3. Explosión de insumos (Synchronous & Robust)
        const platosActivos = order.detalles.filter(d => d.estado !== 'anulado');
        const platoIds = platosActivos.map(d => d.platoId);

        if (platoIds.length > 0) {
            try {
                // Fetch all recipes and their current insumo stocks in one query
                const recetas = await prisma.recetaInsumo.findMany({
                    where: { platoId: { in: platoIds } },
                    include: { insumo: true }
                });

                // Aggregate stock changes in memory to avoid multiple queries for the same insumo
                const insumoUpdates = {};

                for (const detalle of platosActivos) {
                    const recetaDelPlato = recetas.filter(r => r.platoId === detalle.platoId);
                    for (const ingrediente of recetaDelPlato) {
                        if (!ingrediente.insumo) continue;
                        
                        const cantidadConsumida = round2(ingrediente.cantidad * (detalle.cantidad || 1));
                        const insumoId = ingrediente.insumoId;

                        if (!insumoUpdates[insumoId]) {
                            insumoUpdates[insumoId] = {
                                change: 0,
                                currentStock: ingrediente.insumo.stock,
                                name: ingrediente.insumo.nombre,
                                motivos: []
                            };
                        }
                        insumoUpdates[insumoId].change = round2(insumoUpdates[insumoId].change + cantidadConsumida);
                        insumoUpdates[insumoId].motivos.push(`Plato: ${detalle.plato?.nombre || 'Plato'} (x${detalle.cantidad})`);
                    }
                }

                // Perform Insumo stock updates
                const updatePromises = Object.entries(insumoUpdates).map(([insumoId, data]) => {
                    const newStock = round2(data.currentStock - data.change);
                    return prisma.insumo.update({
                        where: { id: parseInt(insumoId) },
                        data: { stock: newStock }
                    }).catch(e => {
                        console.error(`[KARDEX] Error updating stock for insumo ${insumoId}:`, e.message);
                    });
                });
                await Promise.all(updatePromises);

                // Create Movement logs in batch
                const comandaNum = order.numeroComanda || order.id;
                const movimientosData = Object.entries(insumoUpdates).map(([insumoId, data]) => ({
                    insumoId: parseInt(insumoId),
                    tipoMovimiento: 'VENTA',
                    cantidad: round2(-1 * data.change),
                    motivo: `Venta automática Comanda N° ${comandaNum} - ${data.motivos.join(', ')}`,
                    usuarioId: order.usuarioId || 1,
                    fecha: order.fecha || new Date()
                }));

                if (movimientosData.length > 0) {
                    try {
                        await prisma.movimientoInsumo.createMany({
                            data: movimientosData
                        });
                    } catch (e) {
                        console.error("[KARDEX] Error creating batch movimientos:", e.message);
                    }
                }
            } catch (stockError) {
                console.error("[Checkout Stock Explosion Error]:", stockError);
            }
        }

        let emailStatus = null;
        if (email) {
            emailStatus = await sendReceiptEmail(email, closedOrder, order.detalles).catch(err => {
                console.error("[Checkout] Error al enviar comprobante:", err);
                return { sent: false, error: err.message };
            });
        }

        // Responder al cliente una vez completadas las operaciones
        res.json({ ...closedOrder, total, emailStatus, message: "Ticket generated" });
    } catch (error) {
        console.error("Error finalizing payment:", error);
        res.status(500).json({ error: "Error al registrar pago: " + error.message });
    }
});

// 7. Cashier Arqueo Routes
// 7.0 Get Arqueos within a range of dates (For PDF Consolidado)
app.get('/api/cashier/arqueo/report/range', async (req, res) => {
    const { startDate, endDate } = req.query;
    try {
        const tenantId = getTenantId(req);
        if (!startDate || !endDate) {
            return res.status(400).json({ error: "startDate and endDate parameters are required" });
        }

        const start = new Date(`${startDate}T00:00:00-05:00`);
        const end = new Date(`${endDate}T23:59:59-05:00`);

        const arqueos = await prisma.arqueo.findMany({
            where: {
                restauranteId: tenantId,
                fechaInicio: { gte: start, lte: end }
            },
            orderBy: { fechaInicio: 'asc' }
        });

        const detailedArqueos = await Promise.all(arqueos.map(async (arq) => {
            const arqStart = arq.fechaInicio || new Date(0);
            const arqEnd = (arq.estado === 'abierto' || !arq.fechaFin) ? new Date() : arq.fechaFin;

            const [sales, movements, pendingOrders, user] = await Promise.all([
                prisma.comanda.findMany({
                    where: {
                        estado: 'cerrada',
                        fecha: { gte: arqStart, lte: arqEnd }
                    },
                    include: { detalles: { include: { plato: true } }, usuario: true, mesa: true }
                }),
                prisma.movimientoCaja.findMany({
                    where: { arqueoId: arq.id }
                }),
                prisma.comanda.findMany({
                    where: {
                        estado: { notIn: ['cerrada', 'anulada'] }
                    },
                    include: {
                        detalles: {
                            where: { estado: { not: 'anulado' } },
                            include: { plato: true }
                        }
                    }
                }),
                prisma.user.findUnique({
                    where: { id: arq.usuarioId },
                    select: { nombre: true }
                })
            ]);

            const parsePaymentMethod = (metodoPago) => {
                const m = (metodoPago || 'efectivo').toLowerCase();
                if (m.includes('izipay') || m.includes('izi')) return 'izipay';
                if (m.includes('niubiz')) return 'niubiz';
                if (m.includes('plin')) return 'plin';
                if (m.includes('yape')) return 'yape';
                if (m.includes('tarjeta')) return 'tarjeta';
                return 'efectivo';
            };

            const manualIngresos = movements.filter(m => m.tipo === 'INGRESO' && (m.metodoPago === 'efectivo' || !m.metodoPago)).reduce((sum, m) => sum + m.monto, 0);
            const manualEgresos = movements.filter(m => m.tipo === 'EGRESO' && (m.metodoPago === 'efectivo' || !m.metodoPago)).reduce((sum, m) => sum + m.monto, 0);

            const manualIngresosYape = movements.filter(m => m.tipo === 'INGRESO' && m.metodoPago === 'yape').reduce((sum, m) => sum + m.monto, 0);
            const manualEgresosYape = movements.filter(m => m.tipo === 'EGRESO' && m.metodoPago === 'yape').reduce((sum, m) => sum + m.monto, 0);

            const manualIngresosPlin = movements.filter(m => m.tipo === 'INGRESO' && m.metodoPago === 'plin').reduce((sum, m) => sum + m.monto, 0);
            const manualEgresosPlin = movements.filter(m => m.tipo === 'EGRESO' && m.metodoPago === 'plin').reduce((sum, m) => sum + m.monto, 0);

            const inicio = arq.montoInicial;
            const egresos = movements.filter(m => m.tipo === 'EGRESO').reduce((sum, m) => sum + m.monto, 0);

            let totalPropinas = 0;
            let propinasPorMozo = {};

            let incomeDetails = {
                efectivo: 0,
                tarjeta: 0,
                yape: 0,
                izipay: 0,
                plin: 0,
                niubiz: 0,
                manual: manualIngresos
            };

            const salesData = sales.map(order => {
                const subtotal = order.detalles.reduce((s, d) => s + (d.cantidad * d.plato.precio), 0);
                const propina = order.propina || 0;
                totalPropinas += propina;

                if (propina > 0 && order.usuario) {
                    const mozoId = order.usuario.id;
                    if (!propinasPorMozo[mozoId]) {
                        propinasPorMozo[mozoId] = {
                            id: mozoId,
                            nombre: order.usuario.nombre,
                            propinas: 0
                        };
                    }
                    propinasPorMozo[mozoId].propinas += propina;
                }

                const cat = parsePaymentMethod(order.metodoPago);
                if (incomeDetails[cat] !== undefined) {
                    incomeDetails[cat] += subtotal;
                } else {
                    incomeDetails.efectivo += subtotal;
                }

                return {
                    id: order.id,
                    hora: order.fecha,
                    items: order.detalles.map(d => ({
                        cantidad: d.cantidad,
                        descripcion: d.plato.nombre,
                        precio: d.plato.precio,
                        total: d.cantidad * d.plato.precio
                    })),
                    total: subtotal,
                    propina: propina,
                    metodo: order.metodoPago,
                    doc: order.tipoDocumento,
                    mozo: order.usuario?.nombre || 'General',
                    mesa: order.mesa?.numero || 'Barra'
                };
            });

            // Apply manual movements safely (no negative balance)
            incomeDetails.yape = Math.max(0, incomeDetails.yape + manualIngresosYape - manualEgresosYape);
            incomeDetails.plin = Math.max(0, incomeDetails.plin + manualIngresosPlin - manualEgresosPlin);

            const totalPendiente = pendingOrders.reduce((acc, order) => {
                const hasKitchenItems = order.detalles.some(d => 
                    ['listo', 'lista', 'entregado', 'entregada'].includes(d.estado.toLowerCase())
                );
                if (hasKitchenItems) {
                    return acc + order.detalles.reduce((sum, d) => sum + (d.plato.precio * d.cantidad), 0);
                }
                return acc;
            }, 0);

            const totalCaja = arq.montoInicial + manualIngresos + incomeDetails.efectivo - manualEgresos;

            return {
                ...arq,
                numeroSesion: arq.numeroSesion != null ? arq.numeroSesion : arq.id,
                usuario: user || { nombre: 'Administrador' },
                inicio,
                egresos,
                ingresos: incomeDetails,
                totalCaja,
                ventas: salesData,
                totalBruto: salesData.reduce((acc, s) => acc + s.total, 0),
                totalPropinas,
                propinasPorMozo: Object.values(propinasPorMozo),
                totalPendiente,
                movimientos: movements
            };
        }));

        res.json(detailedArqueos);

    } catch (error) {
        console.error("Error fetching range arqueo details:", error);
        res.status(500).json({ error: "Error al obtener arqueos en el rango: " + error.message });
    }
});

// 7.1 Get Specific Arqueo Details (For PDF)
app.get('/api/cashier/arqueo/:id', async (req, res) => {
    const { id } = req.params;
    try {
        const tenantId = getTenantId(req);
        const searchId = parseInt(id);
        const arq = await prisma.arqueo.findFirst({
            where: {
                restauranteId: tenantId,
                OR: [
                    { id: searchId },
                    { numeroSesion: searchId }
                ]
            }
        });
        if (!arq) return res.status(404).json({ error: "Arqueo not found" });

        const startDate = arq.fechaInicio || new Date(0);
        const endDate = (arq.estado === 'abierto' || !arq.fechaFin) ? new Date() : arq.fechaFin;

        // Run queries in parallel
        const [userObj, sales, movements, pendingOrders] = await Promise.all([
            prisma.user.findUnique({
                where: { id: arq.usuarioId },
                select: { id: true, nombre: true, usuario: true }
            }),
            prisma.comanda.findMany({
                where: {
                    estado: 'cerrada',
                    fecha: { gte: startDate, lte: endDate }
                },
                include: { detalles: { include: { plato: true } }, usuario: true, mesa: true }
            }),
            prisma.movimientoCaja.findMany({
                where: { arqueoId: arq.id }
            }),
            prisma.comanda.findMany({
                where: {
                    estado: { notIn: ['cerrada', 'anulada'] }
                },
                include: {
                    detalles: {
                        where: { estado: { not: 'anulado' } },
                        include: { plato: true }
                    }
                }
            })
        ]);

        const parsePaymentMethod = (metodoPago) => {
            const m = (metodoPago || 'efectivo').toLowerCase();
            if (m.includes('izipay') || m.includes('izi')) return 'izipay';
            if (m.includes('niubiz')) return 'niubiz';
            if (m.includes('plin')) return 'plin';
            if (m.includes('yape')) return 'yape';
            if (m.includes('tarjeta')) return 'tarjeta';
            return 'efectivo';
        };

        const manualIngresos = movements.filter(m => m.tipo === 'INGRESO' && (m.metodoPago === 'efectivo' || !m.metodoPago)).reduce((sum, m) => sum + m.monto, 0);
        const manualEgresos = movements.filter(m => m.tipo === 'EGRESO' && (m.metodoPago === 'efectivo' || !m.metodoPago)).reduce((sum, m) => sum + m.monto, 0);

        const manualIngresosYape = movements.filter(m => m.tipo === 'INGRESO' && m.metodoPago === 'yape').reduce((sum, m) => sum + m.monto, 0);
        const manualEgresosYape = movements.filter(m => m.tipo === 'EGRESO' && m.metodoPago === 'yape').reduce((sum, m) => sum + m.monto, 0);

        const manualIngresosPlin = movements.filter(m => m.tipo === 'INGRESO' && m.metodoPago === 'plin').reduce((sum, m) => sum + m.monto, 0);
        const manualEgresosPlin = movements.filter(m => m.tipo === 'EGRESO' && m.metodoPago === 'plin').reduce((sum, m) => sum + m.monto, 0);

        const inicio = arq.montoInicial;
        const egresos = movements.filter(m => m.tipo === 'EGRESO').reduce((sum, m) => sum + m.monto, 0);

        let totalPropinas = 0;
        let propinasPorMozo = {};

        let incomeDetails = {
            efectivo: 0,
            tarjeta: 0,
            yape: 0,
            izipay: 0,
            plin: 0,
            niubiz: 0,
            manual: manualIngresos
        };

        const salesData = sales.map(order => {
            const subtotal = round2(order.detalles.reduce((s, d) => s + ((d.cantidad || 0) * (d.plato?.precio || 0)), 0));
            const propina = round2(order.propina || 0);
            totalPropinas = round2(totalPropinas + propina);

            if (propina > 0 && order.usuario) {
                const mozoId = order.usuario.id;
                if (!propinasPorMozo[mozoId]) {
                    propinasPorMozo[mozoId] = {
                        id: mozoId,
                        nombre: order.usuario.nombre,
                        propinas: 0
                    };
                }
                propinasPorMozo[mozoId].propinas = round2(propinasPorMozo[mozoId].propinas + propina);
            }

            const cat = parsePaymentMethod(order.metodoPago);
            if (incomeDetails[cat] !== undefined) {
                incomeDetails[cat] = round2(incomeDetails[cat] + subtotal);
            } else {
                incomeDetails.efectivo = round2(incomeDetails.efectivo + subtotal);
            }

            return {
                id: order.id,
                hora: order.fecha,
                items: order.detalles.map(d => ({
                    cantidad: d.cantidad || 1,
                    descripcion: d.plato?.nombre || 'Plato',
                    precio: d.plato?.precio || 0,
                    total: round2((d.cantidad || 1) * (d.plato?.precio || 0))
                })),
                total: subtotal,
                propina: propina,
                metodo: order.metodoPago || 'efectivo',
                doc: order.tipoDocumento || 'sin_comprobante',
                mozo: order.usuario?.nombre || 'General',
                mesa: order.mesa?.numero || 'Barra'
            };
        });

        // Apply manual movements safely (no negative balance)
        incomeDetails.yape = round2(Math.max(0, incomeDetails.yape + manualIngresosYape - manualEgresosYape));
        incomeDetails.plin = round2(Math.max(0, incomeDetails.plin + manualIngresosPlin - manualEgresosPlin));

        const totalPendiente = round2(pendingOrders.reduce((acc, order) => {
            const hasKitchenItems = order.detalles.some(d => 
                ['listo', 'lista', 'entregado', 'entregada'].includes((d.estado || '').toLowerCase())
            );
            if (hasKitchenItems) {
                return acc + order.detalles.reduce((sum, d) => sum + ((d.plato?.precio || 0) * (d.cantidad || 0)), 0);
            }
            return acc;
        }, 0));

        const totalCaja = round2(arq.montoInicial + manualIngresos + incomeDetails.efectivo - manualEgresos);

        res.json({
            ...arq,
            numeroSesion: arq.numeroSesion != null ? arq.numeroSesion : arq.id,
            inicio,
            egresos,
            ingresos: incomeDetails,
            totalCaja,
            ventas: salesData,
            totalBruto: salesData.reduce((acc, s) => acc + s.total, 0),
            totalPropinas,
            propinasPorMozo: Object.values(propinasPorMozo),
            totalPendiente,
            movimientos: movements,
            usuario: userObj ? { id: userObj.id, nombre: userObj.nombre, usuario: userObj.usuario } : { id: arq.usuarioId, nombre: 'Hector' },
            responsable: userObj ? userObj.nombre : 'Hector'
        });

    } catch (e) {
        console.error("Error fetching arqueo details:", e);
        res.status(500).json({
            ventas: [],
            totalBruto: 0,
            totalPropinas: 0,
            propinasPorMozo: [],
            totalPendiente: 0,
            movimientos: []
        });
    }
});

// GET /api/cashier/open-accounts
app.get('/api/cashier/open-accounts', async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const comandasActivas = await prisma.comanda.findMany({
            where: { 
                estado: { notIn: ['cerrada', 'anulada'] },
                restauranteId: tenantId
            },
            include: {
                mesa: { select: { id: true, numero: true, mesasHijas: { select: { numero: true } } } },
                usuario: { select: { id: true, nombre: true } },
                detalles: {
                    where: { estado: { notIn: ['anulado'] } },
                    include: {
                        plato: { select: { id: true, nombre: true, precio: true } }
                    }
                }
            },
            orderBy: { fecha: 'asc' }
        });

        // Filtrar comandas que realmente tengan items activos
        const validComandas = (comandasActivas || []).filter(c => c.detalles && c.detalles.length > 0);
        res.json(validComandas);
    } catch (e) {
        console.error('Error en open-accounts:', e);
        res.json([]);
    }
});

// 7.1.5 Fast Cashier Status Check (Ultraligero: solo consulta el estado booleano de arqueo sin calcular balance financiero)
app.get('/api/cashier/status', async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        const tenantId = getTenantId(req);
        const lastArqueo = await prisma.arqueo.findFirst({
            where: { restauranteId: tenantId },
            orderBy: { id: 'desc' },
            select: { id: true, estado: true }
        });
        res.json({
            estado: lastArqueo?.estado || 'cerrado',
            abierto: lastArqueo?.estado === 'abierto'
        });
    } catch (err) {
        console.error("Error en /api/cashier/status:", err);
        res.status(500).json({ error: err.message });
    }
});

// 7.2 Current Balance (REAL IMPLEMENTATION)
app.get('/api/cashier/balance', async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        // Find the LATEST Arqueo
        const lastArqueo = await prisma.arqueo.findFirst({
            where: { restauranteId: tenantId },
            orderBy: { id: 'desc' }
        });

        // Default state if no history exists
        if (!lastArqueo) {
            return res.json({
                estado: 'cerrado',
                inicio: 0,
                egresos: 0,
                ingresos: { efectivo: 0, tarjeta: 0, yape: 0, izipay: 0, plin: 0, niubiz: 0, manual: 0 },
                totalCaja: 0,
                totalBruto: 0,
                totalPendiente: 0,
                ventas: [],
                movimientos: []
            });
        }

        // Determine Time Range
        const startDate = lastArqueo.fechaInicio;
        const endDate = lastArqueo.estado === 'abierto' ? new Date() : (lastArqueo.fechaFin || new Date());

        // Run queries in parallel
        const [sales, movements, pendingOrders] = await Promise.all([
            prisma.comanda.findMany({
                where: {
                    estado: 'cerrada',
                    restauranteId: tenantId,
                    fecha: {
                        gte: startDate,
                        lte: endDate
                    }
                },
                include: { detalles: { include: { plato: true } }, usuario: true, mesa: true }
            }),
            prisma.movimientoCaja.findMany({
                where: { arqueoId: lastArqueo.id }
            }),
            prisma.comanda.findMany({
                where: {
                    estado: { notIn: ['cerrada', 'anulada'] },
                    restauranteId: tenantId
                },
                include: {
                    detalles: {
                        where: { estado: { not: 'anulado' } },
                        include: { plato: true }
                    }
                }
            })
        ]);

        const parsePaymentMethod = (metodoPago) => {
            const m = (metodoPago || 'efectivo').toLowerCase();
            if (m.includes('izipay') || m.includes('izi')) return 'izipay';
            if (m.includes('niubiz')) return 'niubiz';
            if (m.includes('plin')) return 'plin';
            if (m.includes('yape')) return 'yape';
            if (m.includes('tarjeta')) return 'tarjeta';
            return 'efectivo';
        };

        // Calculate manual incomes and egresos segregated by payment method (excluding sales)
        const isManualMovement = (m) => !String(m.concepto || '').toLowerCase().startsWith('venta');
        const manualMovements = (movements || []).filter(isManualMovement);

        const manualIngresos = manualMovements.filter(m => m.tipo === 'INGRESO' && (m.metodoPago === 'efectivo' || !m.metodoPago)).reduce((sum, m) => sum + (m.monto || 0), 0);
        const manualEgresos = manualMovements.filter(m => m.tipo === 'EGRESO' && (m.metodoPago === 'efectivo' || !m.metodoPago)).reduce((sum, m) => sum + (m.monto || 0), 0);

        const manualIngresosYape = manualMovements.filter(m => m.tipo === 'INGRESO' && m.metodoPago === 'yape').reduce((sum, m) => sum + (m.monto || 0), 0);
        const manualEgresosYape = manualMovements.filter(m => m.tipo === 'EGRESO' && m.metodoPago === 'yape').reduce((sum, m) => sum + (m.monto || 0), 0);

        const manualIngresosPlin = manualMovements.filter(m => m.tipo === 'INGRESO' && m.metodoPago === 'plin').reduce((sum, m) => sum + (m.monto || 0), 0);
        const manualEgresosPlin = manualMovements.filter(m => m.tipo === 'EGRESO' && m.metodoPago === 'plin').reduce((sum, m) => sum + (m.monto || 0), 0);

        const totalEgresosAll = manualMovements.filter(m => m.tipo === 'EGRESO').reduce((sum, m) => sum + (m.monto || 0), 0);

        // Dynamic Inicio -> Fixed initial amount
        const inicio = round2(lastArqueo.montoInicial || 0);
        const egresos = round2(totalEgresosAll);

        // Calculate Totals
        let totalBruto = 0;
        let totalPropinas = 0;
        let propinasPorMozo = {};

        let incomeDetails = {
            efectivo: 0,
            tarjeta: 0,
            yape: 0,
            izipay: 0,
            plin: 0,
            niubiz: 0,
            manual: round2(manualIngresos)
        };

        (sales || []).forEach(order => {
            const subtotal = round2((order.detalles || []).reduce((sum, d) => sum + ((d.plato?.precio || 0) * (d.cantidad || 0)), 0));
            const propina = round2(order.propina || 0);

            totalBruto = round2(totalBruto + subtotal);
            totalPropinas = round2(totalPropinas + propina);

            // Acumular propinas por mozo
            if (propina > 0 && order.usuario) {
                const mozoId = order.usuario.id;
                const mozoNombre = order.usuario.nombre;

                if (!propinasPorMozo[mozoId]) {
                    propinasPorMozo[mozoId] = {
                        id: mozoId,
                        nombre: mozoNombre,
                        propinas: 0
                    };
                }
                propinasPorMozo[mozoId].propinas = round2(propinasPorMozo[mozoId].propinas + propina);
            }

            const cat = parsePaymentMethod(order.metodoPago);
            if (incomeDetails[cat] !== undefined) {
                incomeDetails[cat] = round2(incomeDetails[cat] + subtotal);
            } else {
                incomeDetails.efectivo = round2(incomeDetails.efectivo + subtotal);
            }
        });

        // Apply manual digital movements safely
        incomeDetails.yape = round2(Math.max(0, incomeDetails.yape + manualIngresosYape - manualEgresosYape));
        incomeDetails.plin = round2(Math.max(0, incomeDetails.plin + manualIngresosPlin - manualEgresosPlin));

        // Convertir objeto a array para frontend
        const desglosePropinas = Object.values(propinasPorMozo);

        // Calculate total pending based on order state (lista or entregada)
        const totalPendiente = round2((pendingOrders || []).reduce((acc, order) => {
            const hasKitchenItems = (order.detalles || []).some(d => 
                ['listo', 'lista', 'entregado', 'entregada'].includes((d.estado || '').toLowerCase())
            );
            if (hasKitchenItems) {
                return acc + (order.detalles || []).reduce((sum, d) => sum + ((d.plato?.precio || 0) * (d.cantidad || 0)), 0);
            }
            return acc;
        }, 0));

        // totalCaja = Inicio + manualIngresos (efectivo) + cash sales - manualEgresos (efectivo)
        const totalCaja = round2((lastArqueo.montoInicial || 0) + manualIngresos + incomeDetails.efectivo - manualEgresos);

        let userName = 'Caja Prueba';
        if (lastArqueo.usuarioId) {
            const userObj = await prisma.user.findUnique({ where: { id: lastArqueo.usuarioId } });
            if (userObj) userName = userObj.nombre;
        }

        const ventasDetalladas = (sales || []).map(order => ({
            id: order.id,
            hora: order.fecha,
            items: (order.detalles || []).map(d => ({
                id: d.id,
                platoId: d.platoId,
                cantidad: d.cantidad || 1,
                descripcion: d.plato?.nombre || 'Plato',
                precio: d.plato?.precio || 0,
                total: (d.cantidad || 1) * (d.plato?.precio || 0)
            })),
            total: (order.detalles || []).reduce((s, d) => s + ((d.cantidad || 1) * (d.plato?.precio || 0)), 0),
            metodo: order.metodoPago || 'efectivo',
            metodoPago: order.metodoPago || 'efectivo',
            doc: order.tipoDocumento || 'sin_comprobante',
            tipoDocumento: order.tipoDocumento || 'sin_comprobante',
            propina: order.propina || 0,
            waiterName: order.usuario ? order.usuario.nombre : 'Mesero',
            mesaNum: order.mesa ? order.mesa.numero : order.mesaId
        }));

        res.json({
            id: lastArqueo.id,
            numeroSesion: lastArqueo.numeroSesion != null ? lastArqueo.numeroSesion : lastArqueo.id,
            usuarioId: lastArqueo.usuarioId,
            usuarioNombre: userName,
            usuario: { nombre: userName },
            estado: lastArqueo.estado,
            fechaInicio: lastArqueo.fechaInicio,
            fechaFin: lastArqueo.fechaFin,
            inicio,
            egresos,
            ingresos: incomeDetails,
            totalCaja,
            totalBruto,
            totalPropinas,
            propinasPorMozo: desglosePropinas,
            totalPendiente,
            ventas: ventasDetalladas,
            movimientos: manualMovements
        });

    } catch (e) {
        console.error("Error fetching balance:", e);
        res.status(500).json({
            estado: 'cerrado',
            inicio: 0,
            egresos: 0,
            ingresos: { efectivo: 0, tarjeta: 0, yape: 0, izipay: 0, plin: 0, niubiz: 0, manual: 0 },
            totalCaja: 0,
            totalBruto: 0,
            totalPropinas: 0,
            propinasPorMozo: [],
            totalPendiente: 0,
            ventas: [],
            movimientos: []
        });
    }
});

// 8. Critical Reset (Simulation Mode)
app.delete('/api/admin/reset-simulation', async (req, res) => {
    try {
        console.log("EXECUTING HARD RESET...");

        // 1. Wipe Transactional Data
        await prisma.detalleComanda.deleteMany({});
        await prisma.comanda.deleteMany({});
        await prisma.arqueo.deleteMany({});

        // 2. Wipe Ghost Items (Physical Delete of Soft Deleted or specific categories)
        // Delete Products first
        await prisma.plato.deleteMany({
            where: {
                OR: [
                    { deleted: true },
                    { categoria: { nombre: { in: ['Desayunos', 'Desayuno'] } } }
                ]
            }
        });
        // Delete Categories
        await prisma.categoria.deleteMany({
            where: {
                OR: [
                    { deleted: true },
                    { nombre: { in: ['Desayunos', 'Desayuno'] } }
                ]
            }
        });

        // 3. Reset PostgreSQL Sequences (IDs) for Supabase
        await prisma.$executeRawUnsafe(`ALTER SEQUENCE "Arqueo_id_seq" RESTART WITH 1;`).catch(() => { });
        await prisma.$executeRawUnsafe(`ALTER SEQUENCE "Comanda_id_seq" RESTART WITH 1;`).catch(() => { });
        await prisma.$executeRawUnsafe(`ALTER SEQUENCE "DetalleComanda_id_seq" RESTART WITH 1;`).catch(() => { });

        // 4. Reset Tables Status
        await prisma.mesa.updateMany({ data: { estado: 'libre' } });

        console.log("HARD RESET COMPLETE.");
        res.json({ message: "Historial eliminado y contadores reiniciados." });
    } catch (e) {
        console.error("Reset Failed:", e);
        res.status(500).json({ error: "Error en el reseteo: " + e.message });
    }
});

// Register Cash Movement (Manual Ingreso / Egreso)
app.post('/api/cashier/movimientos', async (req, res) => {
    try {
        const { tipo, tipoComprobante, concepto, observacion, monto } = req.body;

        // 1. Validation
        if (!tipo || !['INGRESO', 'EGRESO'].includes(tipo.toUpperCase())) {
            return res.status(400).json({ error: "Tipo de movimiento inválido. Debe ser INGRESO o EGRESO." });
        }
        if (!tipoComprobante || !['boleta', 'factura', 'recibo'].includes(tipoComprobante.toLowerCase())) {
            return res.status(400).json({ error: "Tipo de comprobante inválido. Debe ser boleta, factura o recibo." });
        }
        if (!concepto || concepto.trim() === '') {
            return res.status(400).json({ error: "El concepto es obligatorio." });
        }
        const numericMonto = parseFloat(monto);
        if (isNaN(numericMonto) || numericMonto <= 0) {
            return res.status(400).json({ error: "El monto debe ser un número positivo." });
        }

        // 2. Find active Arqueo
        const tenantId = getTenantId(req);
        const lastArqueo = await prisma.arqueo.findFirst({
            where: { restauranteId: tenantId },
            orderBy: { id: 'desc' }
        });
        if (!lastArqueo || lastArqueo.estado !== 'abierto') {
            return res.status(400).json({ error: "No hay una caja abierta para registrar movimientos." });
        }

        // 3. For EGRESO, check limit
        if (tipo.toUpperCase() === 'EGRESO') {
            const selectedMetodo = (req.body.metodoPago || 'efectivo').toLowerCase();
            
            // Fetch existing movements
            const movements = await prisma.movimientoCaja.findMany({
                where: { arqueoId: lastArqueo.id }
            });

            // Fetch sales
            const startDate = lastArqueo.fechaInicio;
            const endDate = new Date();
            const sales = await prisma.comanda.findMany({
                where: {
                    estado: 'cerrada',
                    fecha: { gte: startDate, lte: endDate }
                },
                include: { detalles: { include: { plato: true } } }
            });

            const parsePaymentMethod = (metodoPago) => {
                const m = (metodoPago || 'efectivo').toLowerCase();
                if (m.includes('izipay') || m.includes('izi')) return 'izipay';
                if (m.includes('niubiz')) return 'niubiz';
                if (m.includes('plin')) return 'plin';
                if (m.includes('yape')) return 'yape';
                if (m.includes('tarjeta')) return 'tarjeta';
                return 'efectivo';
            };

            let availableLimit = 0;
            if (selectedMetodo === 'efectivo') {
                const manualIngresos = movements.filter(m => m.tipo === 'INGRESO' && (m.metodoPago === 'efectivo' || !m.metodoPago)).reduce((sum, m) => sum + m.monto, 0);
                const manualEgresos = movements.filter(m => m.tipo === 'EGRESO' && (m.metodoPago === 'efectivo' || !m.metodoPago)).reduce((sum, m) => sum + m.monto, 0);
                
                let gananciasEfectivo = 0;
                sales.forEach(order => {
                    const cat = parsePaymentMethod(order.metodoPago);
                    if (cat === 'efectivo') {
                        const subtotal = round2((order.detalles || []).reduce((sum, d) => sum + (((d.plato?.precio ?? 0)) * (d.cantidad || 0)), 0));
                        gananciasEfectivo = round2(gananciasEfectivo + subtotal);
                    }
                });
                availableLimit = round2((lastArqueo.montoInicial || 0) + manualIngresos + gananciasEfectivo - manualEgresos);
            } else if (selectedMetodo === 'yape') {
                const manualIngresosYape = movements.filter(m => m.tipo === 'INGRESO' && m.metodoPago === 'yape').reduce((sum, m) => sum + (m.monto || 0), 0);
                const manualEgresosYape = movements.filter(m => m.tipo === 'EGRESO' && m.metodoPago === 'yape').reduce((sum, m) => sum + (m.monto || 0), 0);
                
                let gananciasYape = 0;
                sales.forEach(order => {
                    const cat = parsePaymentMethod(order.metodoPago);
                    if (cat === 'yape') {
                        const subtotal = round2((order.detalles || []).reduce((sum, d) => sum + (((d.plato?.precio ?? 0)) * (d.cantidad || 0)), 0));
                        gananciasYape = round2(gananciasYape + subtotal);
                    }
                });
                availableLimit = round2(Math.max(0, gananciasYape + manualIngresosYape - manualEgresosYape));
            } else if (selectedMetodo === 'plin') {
                const manualIngresosPlin = movements.filter(m => m.tipo === 'INGRESO' && m.metodoPago === 'plin').reduce((sum, m) => sum + (m.monto || 0), 0);
                const manualEgresosPlin = movements.filter(m => m.tipo === 'EGRESO' && m.metodoPago === 'plin').reduce((sum, m) => sum + (m.monto || 0), 0);
                
                let gananciasPlin = 0;
                sales.forEach(order => {
                    const cat = parsePaymentMethod(order.metodoPago);
                    if (cat === 'plin') {
                        const subtotal = round2((order.detalles || []).reduce((sum, d) => sum + (((d.plato?.precio ?? 0)) * (d.cantidad || 0)), 0));
                        gananciasPlin = round2(gananciasPlin + subtotal);
                    }
                });
                availableLimit = round2(Math.max(0, gananciasPlin + manualIngresosPlin - manualEgresosPlin));
            }

            if (numericMonto > availableLimit) {
                return res.status(400).json({ 
                    error: `Monto de egreso supera el límite disponible para el método seleccionado (${selectedMetodo})`
                });
            }
        }

        // 4. Create Movement
        const nuevoMovimiento = await prisma.movimientoCaja.create({
            data: {
                arqueoId: lastArqueo.id,
                tipo: tipo.toUpperCase(),
                tipoComprobante: tipoComprobante.toLowerCase(),
                concepto: concepto.trim(),
                observacion: observacion ? observacion.trim() : null,
                monto: numericMonto,
                metodoPago: tipo.toUpperCase() === 'EGRESO' ? (req.body.metodoPago || 'efectivo').toLowerCase() : 'efectivo'
            }
        });

        res.json({ message: "Movimiento registrado con éxito", movimiento: nuevoMovimiento });
    } catch (e) {
        console.error("Error registering movimiento:", e);
        res.status(500).json({ error: e.message });
    }
});

// Toggle Shift (Open/Close)
app.post('/api/cashier/toggle', async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const lastArqueo = await prisma.arqueo.findFirst({
            where: { restauranteId: tenantId },
            orderBy: { id: 'desc' }
        });
        const currentState = lastArqueo?.estado || 'cerrado';

        if (currentState === 'cerrado') {
            // OPEN NEW SHIFT - Calculate consecutive numeroSesion for this restaurant in parallel
            const [maxArqueo, totalArqueosCount, fallbackAdmin] = await Promise.all([
                prisma.arqueo.findFirst({
                    where: { restauranteId: tenantId, numeroSesion: { not: null } },
                    orderBy: { numeroSesion: 'desc' },
                    select: { numeroSesion: true }
                }),
                prisma.arqueo.count({ where: { restauranteId: tenantId } }),
                req.body.usuarioId
                    ? Promise.resolve(null)
                    : prisma.user.findFirst({ where: { restauranteId: tenantId }, select: { id: true } })
            ]);
            const nextNumeroSesion = Math.max(
                maxArqueo?.numeroSesion || 0,
                totalArqueosCount
            ) + 1;

            const targetUserId = req.body.usuarioId || (fallbackAdmin ? fallbackAdmin.id : 1);

            const newArqueo = await prisma.arqueo.create({
                data: {
                    montoInicial: req.body.montoInicial || 0,
                    usuarioId: targetUserId,
                    estado: 'abierto',
                    fechaInicio: new Date(),
                    restauranteId: tenantId,
                    numeroSesion: nextNumeroSesion
                }
            });
            return res.json({ message: "Caja Abierta", arqueo: newArqueo });
        } else {
            // CLOSE EXISTING SHIFT
            // 1. Validate Pending Orders
            // Find all active orders for this restaurant
            const activeOrders = await prisma.comanda.findMany({
                where: {
                    restauranteId: tenantId,
                    estado: { notIn: ['cerrada', 'anulada'] }
                },
                include: { detalles: { where: { estado: { notIn: ['anulado'] } } } }
            });

            // Check if any of these active orders actually have active items
            const ordersWithItemsCount = activeOrders.filter(order => order.detalles.length > 0).length;

            if (ordersWithItemsCount > 0) {
                return res.status(400).json({
                    error: "No se puede cerrar caja: Hay mesas con pagos o pedidos pendientes.",
                    pendingCount: ordersWithItemsCount
                });
            }

            // 2. Close it
            const closedArqueo = await prisma.arqueo.update({
                where: { id: lastArqueo.id },
                data: {
                    estado: 'cerrado',
                    fechaFin: new Date(),
                    // We could update final amounts here too if we want to freeze them
                }
            });
            return res.json({ message: "Caja Cerrada", arqueo: closedArqueo });
        }
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: e.message });
    }
});

// In-memory cache for immutable closed arqueo calculations
const closedArqueoCache = new Map();

// History Endpoint (Paginated & Filtered)
app.get('/api/cashier/history', async (req, res) => {
    try {
        const { date, startDate, endDate, search, page = 1, limit = 100 } = req.query;
        const tenantId = getTenantId(req);
        const skip = (parseInt(page) - 1) * parseInt(limit);
        const take = parseInt(limit);

        let where = { restauranteId: tenantId };
        if (startDate && endDate) {
            const start = new Date(`${startDate}T00:00:00-05:00`);
            const end = new Date(`${endDate}T23:59:59-05:00`);
            where.fechaInicio = { gte: start, lte: end };
        } else if (date) {
            const start = new Date(`${date}T00:00:00-05:00`);
            const end = new Date(`${date}T23:59:59-05:00`);
            where.fechaInicio = { gte: start, lte: end };
        }

        if (search) {
            const orConditions = [];

            // 1. Numeric ID or Session Number
            if (/^\d+$/.test(search)) {
                const searchNum = parseInt(search, 10);
                orConditions.push({ id: searchNum });
                orConditions.push({ numeroSesion: searchNum });
            }

            // 2. Date format dd/mm (e.g. 26/02)
            const dateMatch = search.match(/^(\d{1,2})[\/\- ](\d{1,2})(?:[\/\- ](\d{2,4}))?$/);
            if (dateMatch) {
                const day = parseInt(dateMatch[1], 10);
                const month = parseInt(dateMatch[2], 10);
                const year = dateMatch[3] ? parseInt(dateMatch[3], 10) : null;

                const pad = (n) => String(n).padStart(2, '0');
                const dateRanges = [];
                if (year) {
                    const fullYear = year < 100 ? 2000 + year : year;
                    const start = new Date(`${fullYear}-${pad(month)}-${pad(day)}T00:00:00-05:00`);
                    const end = new Date(`${fullYear}-${pad(month)}-${pad(day)}T23:59:59-05:00`);
                    if (!isNaN(start.getTime())) {
                        dateRanges.push({ start, end });
                    }
                } else {
                    const currentYear = new Date().getFullYear();
                    for (let y = currentYear - 5; y <= currentYear + 2; y++) {
                        const start = new Date(`${y}-${pad(month)}-${pad(day)}T00:00:00-05:00`);
                        const end = new Date(`${y}-${pad(month)}-${pad(day)}T23:59:59-05:00`);
                        if (!isNaN(start.getTime())) {
                            dateRanges.push({ start, end });
                        }
                    }
                }

                dateRanges.forEach(range => {
                    orConditions.push({ fechaInicio: { gte: range.start, lte: range.end } });
                    orConditions.push({ fechaFin: { gte: range.start, lte: range.end } });
                });
            }

            // 3. State
            orConditions.push({
                estado: {
                    contains: search,
                    mode: 'insensitive'
                }
            });

            // 4. Match users whose name matches search
            const matchingUsers = await prisma.user.findMany({
                where: {
                    nombre: {
                        contains: search,
                        mode: 'insensitive'
                    }
                },
                select: { id: true }
            });
            if (matchingUsers.length > 0) {
                const userIds = matchingUsers.map(u => u.id);
                orConditions.push({
                    usuarioId: {
                        in: userIds
                    }
                });
            }

            if (orConditions.length > 0) {
                if (where.fechaInicio) {
                    where = {
                        AND: [
                            { restauranteId: tenantId },
                            { fechaInicio: where.fechaInicio },
                            { OR: orConditions }
                        ]
                    };
                } else {
                    where = {
                        AND: [
                            { restauranteId: tenantId },
                            { OR: orConditions }
                        ]
                    };
                }
            }
        }

        const [totalCount, arqueos] = await Promise.all([
            prisma.arqueo.count({ where }),
            prisma.arqueo.findMany({
                where,
                orderBy: { id: 'desc' },
                skip,
                take,
                include: { movimientos: true }
            })
        ]);

        if (arqueos.length === 0) {
            return res.json({
                data: [],
                meta: {
                    total: totalCount,
                    page: parseInt(page),
                    totalPages: Math.max(1, Math.ceil(totalCount / take))
                }
            });
        }

        // 1. Single query for all users in this page
        const userIds = [...new Set(arqueos.map(a => a.usuarioId).filter(Boolean))];
        const users = userIds.length > 0 ? await prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, nombre: true }
        }) : [];
        const userMap = new Map(users.map(u => [u.id, u.nombre]));

        // 2. Filter arqueos that need calculation (skip immutable cached closed arqueos)
        const unCachedArqueos = arqueos.filter(a => a.estado === 'abierto' || !closedArqueoCache.has(a.id));
        let allComandasCerradas = [];
        let pendingOrders = [];

        if (unCachedArqueos.length > 0) {
            const minDate = new Date(Math.min(...unCachedArqueos.map(a => (a.fechaInicio ? new Date(a.fechaInicio).getTime() : 0))));
            const maxDate = new Date(Math.max(...unCachedArqueos.map(a => (a.estado === 'abierto' || !a.fechaFin) ? Date.now() : new Date(a.fechaFin).getTime())));
            const hasAbierto = unCachedArqueos.some(a => a.estado === 'abierto');

            const [comandas, pending] = await Promise.all([
                prisma.comanda.findMany({
                    where: {
                        estado: 'cerrada',
                        fecha: { gte: minDate, lte: maxDate }
                    },
                    select: {
                        fecha: true,
                        metodoPago: true,
                        propina: true,
                        detalles: {
                            select: {
                                cantidad: true,
                                plato: { select: { precio: true } }
                            }
                        }
                    }
                }),
                hasAbierto
                    ? prisma.comanda.findMany({
                        where: { estado: { notIn: ['cerrada', 'anulada'] } },
                        include: { detalles: { where: { estado: { not: 'anulado' } }, include: { plato: true } } }
                    })
                    : Promise.resolve([])
            ]);
            allComandasCerradas = comandas;
            pendingOrders = pending;
        }

        const parsePaymentMethod = (metodoPago) => {
            const m = (metodoPago || 'efectivo').toLowerCase();
            if (m.includes('izipay') || m.includes('izi')) return 'izipay';
            if (m.includes('niubiz')) return 'niubiz';
            if (m.includes('plin')) return 'plin';
            if (m.includes('yape')) return 'yape';
            if (m.includes('tarjeta')) return 'tarjeta';
            return 'efectivo';
        };

        const historyData = arqueos.map(arq => {
            if (arq.estado === 'cerrado' && closedArqueoCache.has(arq.id)) {
                return closedArqueoCache.get(arq.id);
            }
            const startDate = arq.fechaInicio ? new Date(arq.fechaInicio) : new Date(0);
            const endDate = (arq.estado === 'abierto' || !arq.fechaFin) ? new Date() : new Date(arq.fechaFin);
            const isAbierto = arq.estado === 'abierto';

            const movements = arq.movimientos || [];
            const comandasCerradas = allComandasCerradas.filter(order => {
                const orderTime = new Date(order.fecha).getTime();
                return orderTime >= startDate.getTime() && orderTime <= endDate.getTime();
            });

            const isManualMovement = (m) => !String(m.concepto || '').toLowerCase().startsWith('venta');
            const manualMovements = movements.filter(isManualMovement);

            const manualIngresos = manualMovements.filter(m => m.tipo === 'INGRESO' && (m.metodoPago === 'efectivo' || !m.metodoPago)).reduce((sum, m) => sum + (m.monto || 0), 0);
            const manualEgresos = manualMovements.filter(m => m.tipo === 'EGRESO' && (m.metodoPago === 'efectivo' || !m.metodoPago)).reduce((sum, m) => sum + (m.monto || 0), 0);

            const manualIngresosYape = manualMovements.filter(m => m.tipo === 'INGRESO' && m.metodoPago === 'yape').reduce((sum, m) => sum + (m.monto || 0), 0);
            const manualEgresosYape = manualMovements.filter(m => m.tipo === 'EGRESO' && m.metodoPago === 'yape').reduce((sum, m) => sum + (m.monto || 0), 0);

            const manualIngresosPlin = manualMovements.filter(m => m.tipo === 'INGRESO' && m.metodoPago === 'plin').reduce((sum, m) => sum + (m.monto || 0), 0);
            const manualEgresosPlin = manualMovements.filter(m => m.tipo === 'EGRESO' && m.metodoPago === 'plin').reduce((sum, m) => sum + (m.monto || 0), 0);

            const totalEgresosAll = manualMovements.filter(m => m.tipo === 'EGRESO').reduce((sum, m) => sum + (m.monto || 0), 0);

            const inicio = round2(arq.montoInicial || 0);
            const egresos = round2(totalEgresosAll);

            let totalBruto = 0;
            let totalPropinas = 0;
            let incomeDetails = {
                efectivo: 0,
                tarjeta: 0,
                yape: 0,
                izipay: 0,
                plin: 0,
                niubiz: 0,
                manual: round2(manualIngresos)
            };

            comandasCerradas.forEach(order => {
                const subtotal = round2((order.detalles || []).reduce((sum, d) => sum + (((d.plato?.precio ?? 0)) * (d.cantidad || 0)), 0));
                totalBruto = round2(totalBruto + subtotal);
                totalPropinas = round2(totalPropinas + (order.propina || 0));

                const cat = parsePaymentMethod(order.metodoPago);
                if (incomeDetails[cat] !== undefined) {
                    incomeDetails[cat] = round2(incomeDetails[cat] + subtotal);
                } else {
                    incomeDetails.efectivo = round2(incomeDetails.efectivo + subtotal);
                }
            });

            // Apply manual movements safely (no negative balance)
            incomeDetails.yape = round2(Math.max(0, incomeDetails.yape + manualIngresosYape - manualEgresosYape));
            incomeDetails.plin = round2(Math.max(0, incomeDetails.plin + manualIngresosPlin - manualEgresosPlin));

            const totalPendiente = isAbierto ? round2(pendingOrders.reduce((acc, order) => {
                const hasKitchenItems = (order.detalles || []).some(d => 
                    ['listo', 'lista', 'entregado', 'entregada'].includes((d.estado || '').toLowerCase())
                );
                if (hasKitchenItems) {
                    return acc + (order.detalles || []).reduce((sum, d) => sum + (((d.plato?.precio ?? 0)) * (d.cantidad || 0)), 0);
                }
                return acc;
            }, 0)) : 0;

            const userName = userMap.get(arq.usuarioId) || 'Hector';

            const result = {
                id: arq.id,
                numeroSesion: arq.numeroSesion != null ? arq.numeroSesion : arq.id,
                fechaInicio: arq.fechaInicio,
                fechaFin: arq.fechaFin,
                estado: arq.estado,
                inicio,
                egresos,
                ingresos: incomeDetails,
                totalCaja: round2((arq.montoInicial || 0) + manualIngresos + incomeDetails.efectivo - manualEgresos),
                totalBruto,
                totalPropinas,
                totalPendiente,
                usuario: { nombre: userName }
            };

            if (arq.estado === 'cerrado') {
                closedArqueoCache.set(arq.id, result);
            }

            return result;
        });

        res.json({
            data: historyData,
            meta: {
                total: totalCount,
                page: parseInt(page),
                totalPages: Math.max(1, Math.ceil(totalCount / take))
            }
        });
    } catch (error) {
        console.error('❌ Error en /api/cashier/history:', error);
        res.status(500).json({ error: error.message, data: [], meta: { total: 0, page: 1, totalPages: 1 } });
    }
});



// 9. Staff Stats & Reset (Strict Daily Logic + Destructive Reset)
app.delete('/api/staff/reset-metrics', async (req, res) => {
    try {
        const { fecha } = req.query;
        let queryStart, queryEnd;

        if (fecha) {
            queryStart = new Date(fecha + "T00:00:00");
            queryEnd = new Date(fecha + "T23:59:59.999");
        } else {
            const x = new Date();
            queryStart = new Date(x.getFullYear(), x.getMonth(), x.getDate(), 0, 0, 0);
            queryEnd = new Date(x.getFullYear(), x.getMonth(), x.getDate(), 23, 59, 59, 999);
        }

        console.log("DESTRUCTIVE RESET FOR:", queryStart.toDateString());

        const deleted = await prisma.comanda.deleteMany({
            where: {
                fecha: { gte: queryStart, lte: queryEnd }
            }
        });

        res.json({ message: `Registros de ${fecha || 'Hoy'} eliminados (${deleted.count} comandas).` });

    } catch (e) {
        console.error("Reset Error:", e);
        res.status(500).json({ error: "Error resetting metrics" });
    }
});

app.get('/api/staff/stats', async (req, res) => {
    try {
        const { fecha } = req.query;
        let startDate, endDate;

        if (fecha) {
            startDate = new Date(fecha + "T00:00:00");
            endDate = new Date(fecha + "T23:59:59.999");
        } else {
            const now = new Date();
            startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
            endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
        }

        const waiters = await prisma.user.findMany({
            where: { rol: { in: ['mozo', 'admin'] } },
            include: {
                comandas: {
                    where: {
                        fecha: { gte: startDate, lte: endDate },
                        estado: 'cerrada'
                    },
                    include: { detalles: { include: { plato: true } } }
                }
            }
        });

        const waitersStats = waiters.map(w => {
            const totalTables = w.comandas.length;
            const totalSales = w.comandas.reduce((acc, order) => {
                return acc + order.detalles.reduce((sum, d) => sum + (d.plato.precio * d.cantidad), 0);
            }, 0);

            return {
                id: w.id,
                nombre: w.nombre,
                totalTables,
                totalSales
            };
        });

        const cooks = await prisma.user.findMany({
            where: { rol: { in: ['cocina', 'admin'] } },
            include: {
                detallesCocina: {
                    where: {
                        fechaPreparacion: { gte: startDate, lte: endDate },
                        estado: 'listo'
                    },
                    include: { plato: true }
                }
            }
        });

        const cooksStats = cooks.map(c => {
            const totalDishes = c.detallesCocina.length;
            let totalMinutes = 0;
            let countWithTime = 0;

            c.detallesCocina.forEach(d => {
                if (d.fechaPreparacion && d.fechaListo) {
                    const diffMs = new Date(d.fechaListo) - new Date(d.fechaPreparacion);
                    const mins = diffMs / 60000;
                    if (mins > 0 && mins < 240) {
                        totalMinutes += mins;
                        countWithTime++;
                    }
                }
            });

            const avgTimeMin = countWithTime > 0 ? (totalMinutes / countWithTime) : 0;

            return {
                id: c.id,
                nombre: c.nombre,
                totalDishes,
                avgTimeMin
            };
        });

        res.json({ waiters: waitersStats, cooks: cooksStats });

    } catch (e) {
        console.error(e);
        res.status(500).json({ error: "Error fetching staff stats" });
    }
});

// ============================================
// RESUMEN GENERAL DASHBOARD API ENDPOINT
// Scoped to current restaurant tenant (getTenantId)
// ============================================
app.get('/api/dashboard/resumen-general', async (req, res) => {
    try {
        const tenantId = getTenantId(req);

        const restaurante = await prisma.restaurante.findUnique({
            where: { id: tenantId }
        });

        // 1. Fetch comandas of this restaurant (scoped strictly to tenantId)
        const comandas = await prisma.comanda.findMany({
            where: { restauranteId: tenantId },
            include: {
                usuario: { select: { id: true, nombre: true } },
                mesa: true,
                detalles: {
                    include: {
                        plato: {
                            include: { categoria: true }
                        },
                        cocinero: { select: { id: true, nombre: true } }
                    }
                }
            },
            orderBy: { fecha: 'desc' }
        });

        // Date calculation for Peru UTC-5
        const now = new Date();
        const peruOffsetMs = -5 * 60 * 60 * 1000;
        const peruNow = new Date(now.getTime() + peruOffsetMs);
        const todayStr = peruNow.toISOString().slice(0, 10);

        const isToday = (dateVal) => {
            if (!dateVal) return false;
            const d = new Date(new Date(dateVal).getTime() + peruOffsetMs);
            return d.toISOString().slice(0, 10) === todayStr;
        };

        const todayComandas = comandas.filter(c => isToday(c.fecha));

        // Total de pedidos comandados en este local
        const totalOrders = comandas.filter(c => c.estado !== 'anulada').length;

        // Pedidos en proceso en cocina hoy
        const inProgressComandas = todayComandas.filter(c => {
            if (c.estado === 'preparando') return true;
            return c.detalles.some(d => d.estado === 'en_proceso' || d.estado === 'preparando');
        });
        const inProgressCount = inProgressComandas.length;

        // Pedidos completados / listos hoy
        const completedComandas = todayComandas.filter(c => {
            if (c.estado === 'lista' || c.estado === 'cerrada') return true;
            return c.detalles.length > 0 && c.detalles.every(d => d.estado === 'listo' || d.estado === 'entregado');
        });
        const completedCount = completedComandas.length;

        // Platos vendidos hoy (completados sin anulaciones / mermas)
        let dishesSold = 0;
        for (const c of todayComandas) {
            if (c.estado !== 'anulada') {
                for (const d of c.detalles) {
                    if (d.estado === 'listo' || d.estado === 'entregado' || c.estado === 'cerrada' || c.estado === 'lista') {
                        if (d.estado !== 'anulado') {
                            dishesSold += (d.cantidad || 1);
                        }
                    }
                }
            }
        }

        // Ingresos de hoy en Soles
        let todayIncome = 0;
        for (const c of todayComandas) {
            if (c.estado !== 'anulada') {
                for (const d of c.detalles) {
                    if (d.estado !== 'anulado') {
                        const price = d.plato?.precio || 0;
                        todayIncome += price * (d.cantidad || 1);
                    }
                }
            }
        }

        // Fallback a arqueo abierto si las comandas no registran montos hoy
        if (todayIncome === 0) {
            const arqueo = await prisma.arqueo.findFirst({
                where: { restauranteId: tenantId, estado: 'abierto' }
            });
            if (arqueo) {
                todayIncome = (arqueo.ingresos?.efectivo || 0) + 
                              (arqueo.ingresos?.yape || 0) + 
                              (arqueo.ingresos?.plin || 0) + 
                              (arqueo.ingresos?.tarjeta || 0);
            }
        }

        // Estado de cocina en tiempo real (sincronizado con /api/kitchen/queue)
        const activeKitchenItems = await prisma.detalleComanda.findMany({
            where: {
                estado: { notIn: ['entregado', 'anulado'] },
                comanda: {
                    estado: { notIn: ['cerrada', 'anulada'] },
                    restauranteId: tenantId
                },
                plato: {
                    categoria: { enviarCocina: true }
                }
            },
            select: { id: true, estado: true, cantidad: true }
        });

        let kitchenListos = 0;
        let kitchenEnProceso = 0;
        let kitchenPendientes = 0;

        for (const item of activeKitchenItems) {
            const qty = item.cantidad || 1;
            if (item.estado === 'listo' || item.estado === 'lista') {
                kitchenListos += qty;
            } else if (item.estado === 'preparando' || item.estado === 'en_proceso') {
                kitchenEnProceso += qty;
            } else {
                kitchenPendientes += qty;
            }
        }

        // Últimos pedidos del local actual (sincronizados con estado de cocina)
        const latestOrders = comandas.slice(0, 20).map(c => {
            const totalQty = c.detalles.reduce((acc, d) => acc + (d.cantidad || 1), 0);
            const totalMonto = c.detalles.reduce((acc, d) => acc + ((d.plato?.precio || 0) * (d.cantidad || 1)), 0);

            let dishSummary = 'Pedido General';
            if (c.detalles.length > 0) {
                const first = c.detalles[0].plato?.nombre || 'Plato';
                dishSummary = c.detalles.length > 1 ? `${first} (+${c.detalles.length - 1})` : first;
            }

            // Mapeo sincronizado con Cocina: 'Pendiente', 'Listo', 'En Proceso'
            let mappedStatus = 'Pendiente';
            if (c.detalles.length > 0 && c.detalles.every(d => d.estado === 'listo' || d.estado === 'entregado')) {
                mappedStatus = 'Listo';
            } else if (c.detalles.some(d => d.estado === 'en_proceso' || d.estado === 'preparando')) {
                mappedStatus = 'En Proceso';
            } else if (c.estado === 'preparando') {
                mappedStatus = 'En Proceso';
            } else if (c.estado === 'lista' || c.estado === 'cerrada') {
                mappedStatus = 'Listo';
            }

            const dt = new Date(c.fecha);
            const timeStr = dt.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false });
            const dateStr = dt.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric' });

            return {
                id: `CMD-${c.numeroComanda || c.id}`,
                comandaId: c.id,
                customer: c.razonSocial || c.documentoCliente || (c.mesa ? `Mesa ${c.mesa.numero}` : 'Cliente Salón'),
                dateTime: `${timeStr} · ${dateStr}`,
                dish: dishSummary,
                quantity: totalQty,
                status: mappedStatus,
                tableOrChannel: c.mesa ? `Mesa ${c.mesa.numero}` : 'Salón',
                waiter: c.usuario?.nombre || 'Mozo',
                totalPen: totalMonto,
                totalUsd: Number((totalMonto / 3.75).toFixed(2)),
                notes: c.observacion || c.detalles.find(d => d.observacion)?.observacion || '',
                items: c.detalles.map(d => ({
                    id: d.id,
                    nombre: d.plato?.nombre || 'Item',
                    cantidad: d.cantidad || 1,
                    precio: d.plato?.precio || 0,
                    observacion: d.observacion || '',
                    estado: d.estado
                }))
            };
        });

        // Menú popular por períodos (Hoy, Esta Semana, Este Mes)
        const calculatePopular = (comandaList) => {
            const map = {};
            for (const c of comandaList) {
                for (const d of c.detalles) {
                    if (d.estado !== 'anulado' && d.plato) {
                        const pid = d.plato.id;
                        if (!map[pid]) {
                            map[pid] = {
                                id: String(pid),
                                name: d.plato.nombre,
                                category: d.plato.categoria?.nombre || 'Plato',
                                imageUrl: d.plato.imagen || d.plato.imagenUrl || '',
                                rating: '4,8',
                                orders: 0,
                                revenuePen: 0,
                                revenueUsd: 0
                            };
                        }
                        map[pid].orders += (d.cantidad || 1);
                        const sub = (d.plato.precio || 0) * (d.cantidad || 1);
                        map[pid].revenuePen += sub;
                        map[pid].revenueUsd = Number((map[pid].revenuePen / 3.75).toFixed(2));
                    }
                }
            }
            return Object.values(map).sort((a, b) => b.orders - a.orders).slice(0, 5);
        };

        // Semana y Mes
        const oneWeekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        const oneMonthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

        const weekComandas = comandas.filter(c => new Date(c.fecha) >= oneWeekAgo);
        const monthComandas = comandas.filter(c => new Date(c.fecha) >= oneMonthAgo);

        const popularHoy = calculatePopular(todayComandas);
        const popularSemana = calculatePopular(weekComandas);
        const popularMes = calculatePopular(monthComandas);

        res.json({
            restauranteNombre: restaurante?.nombre || 'Búnker',
            totalOrders,
            inProgressCount,
            completedCount,
            dishesSold,
            todayIncome,
            kitchenStatus: {
                listos: kitchenListos,
                en_proceso: kitchenEnProceso,
                pendientes: kitchenPendientes,
                target: 50
            },
            latestOrders,
            popularMenu: {
                'Hoy': popularHoy,
                'Esta Semana': popularSemana,
                'Este Mes': popularMes
            }
        });
    } catch (err) {
        console.error('Error en /api/dashboard/resumen-general:', err);
        res.status(500).json({ error: err.message });
    }
});

// New statistics endpoints for HomeView (Optimized read-only queries with index range filters)
app.get('/api/stats/weekly-earnings', async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const now = new Date();
        const day = now.getDay();
        const diff = now.getDate() - day + (day === 0 ? -6 : 1);
        const startOfWeek = new Date(now.setDate(diff));
        startOfWeek.setHours(0, 0, 0, 0);
        
        const endOfWeek = new Date(startOfWeek);
        endOfWeek.setDate(endOfWeek.getDate() + 6);
        endOfWeek.setHours(23, 59, 59, 999);
        
        const comandas = await prisma.comanda.findMany({
            where: {
                estado: 'cerrada',
                restauranteId: tenantId,
                fecha: { gte: startOfWeek, lte: endOfWeek }
            },
            select: {
                detalles: {
                    where: { estado: { not: 'anulado' } },
                    select: {
                        cantidad: true,
                        plato: { select: { precio: true } }
                    }
                }
            }
        });
        
        const total = comandas.reduce((acc, c) => {
            return acc + c.detalles.reduce((sum, d) => sum + (d.plato.precio * d.cantidad), 0);
        }, 0);
        
        res.json({ total });
    } catch (err) {
        console.error("Error en /api/stats/weekly-earnings:", err);
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/stats/transactions', async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { fecha } = req.query;
        let startDate, endDate;
        if (fecha) {
            startDate = new Date(fecha + "T00:00:00");
            endDate = new Date(fecha + "T23:59:59.999");
        } else {
            const now = new Date();
            startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
            endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
        }
        
        const comandas = await prisma.comanda.findMany({
            where: {
                estado: 'cerrada',
                restauranteId: tenantId,
                fecha: { gte: startDate, lte: endDate }
            },
            select: {
                id: true,
                fecha: true,
                metodoPago: true,
                mesa: { select: { numero: true } },
                usuario: { select: { nombre: true } },
                detalles: {
                    where: { estado: { not: 'anulado' } },
                    select: {
                        cantidad: true,
                        plato: { select: { precio: true } }
                    }
                }
            },
            orderBy: { fecha: 'desc' }
        });
        
        const transactions = comandas.map(v => {
            const total = v.detalles.reduce((sum, d) => sum + (d.plato.precio * d.cantidad), 0);
            return {
                id: v.id,
                tableName: v.mesa ? `Mesa ${v.mesa.numero}` : 'Mesa',
                closedAt: new Date(v.fecha).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' }),
                waiterName: v.usuario ? v.usuario.nombre : 'Mesero',
                total: total,
                metodo: v.metodoPago || 'Efectivo'
            };
        });
        
        res.json(transactions);
    } catch (err) {
        console.error("Error en /api/stats/transactions:", err);
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/stats/fund-flow', async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { range } = req.query; // 'week' or 'month'
        const now = new Date();
        let startDate = new Date();
        
        if (range === 'month') {
            startDate.setDate(now.getDate() - 29); // 30 days total
        } else {
            startDate.setDate(now.getDate() - 6); // 7 days total (week)
        }
        startDate.setHours(0, 0, 0, 0);
        
        const comandas = await prisma.comanda.findMany({
            where: {
                estado: 'cerrada',
                restauranteId: tenantId,
                fecha: { gte: startDate }
            },
            select: {
                fecha: true,
                detalles: {
                    where: { estado: { not: 'anulado' } },
                    select: {
                        cantidad: true,
                        plato: { select: { precio: true } }
                    }
                }
            }
        });
        
        const dailySum = {};
        comandas.forEach(c => {
            const dateStr = new Date(c.fecha).toISOString().split('T')[0];
            const total = c.detalles.reduce((sum, d) => sum + (d.plato.precio * d.cantidad), 0);
            dailySum[dateStr] = (dailySum[dateStr] || 0) + total;
        });
        
        const result = [];
        let current = new Date(startDate);
        const daysOfWeek = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
        
        while (current <= now) {
            const dateStr = current.toISOString().split('T')[0];
            const dayName = daysOfWeek[current.getDay()];
            const label = `${dayName} ${current.getDate()}`;
            
            result.push({
                date: dateStr,
                label,
                amount: dailySum[dateStr] || 0
            });
            
            current.setDate(current.getDate() + 1);
        }
        
        res.json(result);
    } catch (err) {
        console.error("Error en /api/stats/fund-flow:", err);
        res.status(500).json({ error: err.message });
    }
});

// 10. Logistics & Recipes (NEW)
app.get('/api/insumos', async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const insumos = await prisma.insumo.findMany({ 
            where: { deleted: false, restauranteId: tenantId } 
        });
        res.json(insumos);
    } catch (e) {
        console.error("Error fetching insumos:", e);
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/insumos/alertas', async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const insumos = await prisma.insumo.findMany({
            where: {
                deleted: false,
                restauranteId: tenantId,
                notificarAlerta: true,
                stock: { lte: prisma.insumo.fields.stockMinimo } // Valid Prisma 5+ comparison
            },
            select: { id: true, nombre: true, stock: true, stockMinimo: true, unidadMedida: true }
        });
        res.json(insumos);
    } catch (e) {
        // Fallback for earlier Prisma versions if needed
        try {
            const tenantId = getTenantId(req);
            const allAlerta = await prisma.insumo.findMany({ 
                where: { deleted: false, restauranteId: tenantId, notificarAlerta: true } 
            });
            const filtered = allAlerta.filter(i => i.stock <= i.stockMinimo);
            res.json(filtered.map(i => ({ id: i.id, nombre: i.nombre, stock: i.stock, stockMinimo: i.stockMinimo, unidadMedida: i.unidadMedida })));
        } catch (err) {
            console.error('❌ Error en /api/insumos/alertas:', err);
            res.json([]);
        }
    }
});

app.post('/api/insumos', async (req, res) => {
    const { nombre, precioCompra, unidadMedida, stock, stockMinimo, notificarAlerta, almacen } = req.body;
    try {
        const tenantId = getTenantId(req);

        // Lógica de coincidencia palabra por palabra para insumos
        const existingInsumos = await prisma.insumo.findMany({
            where: { deleted: false, restauranteId: tenantId }
        });
        const matched = existingInsumos.find(ins => areNamesMatching(nombre, ins.nombre));
        const safeStockMinimo = (stockMinimo !== undefined && stockMinimo !== null && String(stockMinimo).trim() !== '')
            ? (parseFloat(stockMinimo) || 0)
            : 0;

        if (matched) {
            const updated = await prisma.insumo.update({
                where: { id: matched.id },
                data: {
                    precioCompra: precioCompra !== undefined ? (parseFloat(precioCompra) || 0) : matched.precioCompra,
                    unidadMedida: unidadMedida || matched.unidadMedida,
                    stock: stock !== undefined ? (parseFloat(stock) || 0) : matched.stock,
                    stockMinimo: stockMinimo !== undefined ? safeStockMinimo : matched.stockMinimo,
                    notificarAlerta: notificarAlerta !== undefined ? Boolean(notificarAlerta) : matched.notificarAlerta,
                    almacen: almacen || matched.almacen,
                    fechaActualizacion: new Date()
                }
            });
            return res.json(updated);
        }

        // Si estaba soft-deleted, restaurar
        const softDeleted = await prisma.insumo.findFirst({
            where: {
                nombre: { equals: (nombre || '').trim(), mode: 'insensitive' },
                restauranteId: tenantId,
                deleted: true
            }
        });
        if (softDeleted) {
            const restored = await prisma.insumo.update({
                where: { id: softDeleted.id },
                data: {
                    precioCompra: precioCompra !== undefined ? (parseFloat(precioCompra) || 0) : softDeleted.precioCompra,
                    unidadMedida: unidadMedida || softDeleted.unidadMedida,
                    stock: stock !== undefined ? (parseFloat(stock) || 0) : softDeleted.stock,
                    stockMinimo: safeStockMinimo,
                    notificarAlerta: notificarAlerta !== undefined ? Boolean(notificarAlerta) : softDeleted.notificarAlerta,
                    almacen: almacen || softDeleted.almacen,
                    deleted: false,
                    activo: true,
                    fechaActualizacion: new Date()
                }
            });
            return res.json(restored);
        }

        const insumo = await prisma.insumo.create({
            data: {
                nombre,
                precioCompra: parseFloat(precioCompra) || 0,
                unidadMedida: unidadMedida || 'kg',
                stock: parseFloat(stock) || 0,
                stockMinimo: safeStockMinimo,
                notificarAlerta: Boolean(notificarAlerta),
                almacen: almacen || 'Congelador',
                fechaActualizacion: new Date(),
                restauranteId: tenantId
            }
        });
        res.json(insumo);
    } catch (e) {
        console.error('Error al registrar insumo:', e);
        let errorMsg = 'Error al registrar el insumo en el sistema.';
        if (e.message && e.message.includes('Unique constraint')) {
            errorMsg = `Ya existe un insumo con el nombre "${nombre}".`;
        } else if (e.message && e.message.includes('stockMinimo')) {
            errorMsg = 'El stock mínimo debe ser un número válido.';
        } else if (e.message) {
            const cleanMsg = e.message
                .replace(/Invalid `prisma.*` invocation:[\s\S]*?\n/g, '')
                .replace(/Argument `.*` must not be null\./g, 'Datos requeridos no válidos.')
                .trim();
            if (cleanMsg && cleanMsg.length < 150 && !cleanMsg.includes('{') && !cleanMsg.includes('}')) {
                errorMsg = cleanMsg;
            }
        }
        res.status(400).json({ error: errorMsg });
    }
});

app.get('/api/insumos/:id/platos', async (req, res) => {
    const { id } = req.params;
    try {
        const tenantId = getTenantId(req);
        const insumoId = parseInt(id, 10);
        if (isNaN(insumoId)) return res.json([]);

        // Resolver restauranteId del insumo directamente como primera fuente de verdad
        const insumoRecord = await prisma.insumo.findUnique({
            where: { id: insumoId },
            select: { id: true, restauranteId: true }
        });
        const resolvedTenantId = insumoRecord?.restauranteId || tenantId;

        const recetas = await prisma.recetaInsumo.findMany({
            where: {
                insumoId: insumoId,
                plato: {
                    deleted: false,
                    ...(resolvedTenantId ? { restauranteId: resolvedTenantId } : {})
                }
            },
            include: {
                plato: {
                    include: {
                        categoria: true
                    }
                },
                insumo: true
            }
        });

        const platos = recetas.map(r => {
            const costo = Number((r.cantidad * (r.insumo.precioCompra || 0)).toFixed(2));
            return {
                id: r.plato.id,
                nombre: r.plato.nombre,
                categoria: r.plato.categoria?.nombre || 'General',
                imagen: r.plato.imagen,
                cantidad: r.cantidad,
                unidad: r.insumo.unidadMedida,
                costo: costo
            };
        });

        res.json(platos);
    } catch (e) {
        console.error('Error fetching platos de insumo:', e);
        res.status(500).json({ error: e.message });
    }
});

app.put('/api/insumos/:id', async (req, res) => {
    const { id } = req.params;
    const { nombre, precioCompra, unidadMedida, stock, stockMinimo, notificarAlerta, activo, almacen } = req.body;
    try {
        const updateData = { fechaActualizacion: new Date() };
        if (nombre) updateData.nombre = nombre;
        if (precioCompra !== undefined) updateData.precioCompra = parseFloat(precioCompra) || 0;
        if (unidadMedida) updateData.unidadMedida = unidadMedida;
        if (stock !== undefined) updateData.stock = parseFloat(stock) || 0;
        if (stockMinimo !== undefined) {
            updateData.stockMinimo = (stockMinimo !== null && String(stockMinimo).trim() !== '') ? (parseFloat(stockMinimo) || 0) : 0;
        }
        if (notificarAlerta !== undefined) updateData.notificarAlerta = Boolean(notificarAlerta);
        if (activo !== undefined) updateData.activo = Boolean(activo);
        if (almacen) updateData.almacen = almacen;

        const insumo = await prisma.insumo.update({
            where: { id: parseInt(id) },
            data: updateData
        });
        res.json(insumo);
    } catch (e) {
        console.error('Error al actualizar insumo:', e);
        res.status(400).json({ error: 'Error al actualizar el insumo en el sistema.' });
    }
});

app.post('/api/insumos/bulk-move', async (req, res) => {
    const { ids, targetAlmacen } = req.body;
    try {
        if (!Array.isArray(ids) || ids.length === 0 || !targetAlmacen) {
            return res.status(400).json({ error: "Datos de traslado incompletos" });
        }
        const tenantId = getTenantId(req);
        const numericIds = ids.map(id => parseInt(id)).filter(id => !isNaN(id));
        await prisma.insumo.updateMany({
            where: {
                id: { in: numericIds },
                restauranteId: tenantId
            },
            data: {
                almacen: targetAlmacen,
                fechaActualizacion: new Date()
            }
        });
        res.json({ success: true, count: numericIds.length });
    } catch (e) {
        console.error('Error al trasladar insumos:', e);
        res.status(500).json({ error: 'Error al trasladar los insumos.' });
    }
});

app.post('/api/insumos/rename-almacen', async (req, res) => {
    const { oldName, newName } = req.body;
    try {
        if (!oldName || !newName) {
            return res.status(400).json({ error: "Nombres requeridos" });
        }
        const tenantId = getTenantId(req);
        const result = await prisma.insumo.updateMany({
            where: {
                almacen: oldName,
                restauranteId: tenantId
            },
            data: {
                almacen: newName,
                fechaActualizacion: new Date()
            }
        });
        res.json({ success: true, updatedCount: result.count });
    } catch (e) {
        console.error('Error al renombrar almacén:', e);
        res.status(500).json({ error: 'Error al renombrar el almacén.' });
    }
});

app.post('/api/insumos/delete-almacen', async (req, res) => {
    const { name, targetAlmacen } = req.body;
    try {
        if (!name) {
            return res.status(400).json({ error: "Nombre de almacén requerido" });
        }
        const tenantId = getTenantId(req);
        if (targetAlmacen) {
            await prisma.insumo.updateMany({
                where: {
                    almacen: name,
                    restauranteId: tenantId
                },
                data: {
                    almacen: targetAlmacen,
                    fechaActualizacion: new Date()
                }
            });
        }
        res.json({ success: true });
    } catch (e) {
        console.error('Error al eliminar almacén:', e);
        res.status(500).json({ error: 'Error al eliminar el almacén.' });
    }
});

app.post('/api/insumos/bulk-delete', async (req, res) => {
    const { ids } = req.body;
    try {
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ error: "No se proporcionaron IDs válidos" });
        }
        const numericIds = ids.map(id => parseInt(id)).filter(id => !isNaN(id));
        await prisma.insumo.updateMany({
            where: { id: { in: numericIds } },
            data: { deleted: true, activo: false }
        });
        res.json({ message: `${numericIds.length} insumos eliminados con éxito.` });
    } catch (e) {
        res.status(500).json({ error: 'Error al eliminar insumos en lote.' });
    }
});

app.delete('/api/insumos/:id', async (req, res) => {
    const { id } = req.params;
    try {
        await prisma.insumo.update({
            where: { id: parseInt(id) },
            data: { deleted: true, activo: false }
        });
        res.json({ message: "Insumo eliminado." });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Obtener receta de un plato
app.get('/api/recetas/:platoId', async (req, res) => {
    const { platoId } = req.params;
    try {
        const idNum = parseInt(platoId, 10);
        if (isNaN(idNum)) return res.json([]);

        const plato = await prisma.plato.findUnique({
            where: { id: idNum },
            select: { id: true, restauranteId: true, deleted: true }
        });
        if (!plato || plato.deleted) {
            return res.json([]);
        }

        const receta = await prisma.recetaInsumo.findMany({
            where: { platoId: idNum },
            include: { insumo: true }
        });
        res.json(receta);
    } catch (e) {
        console.error("Error fetching receta:", e);
        res.status(500).json([]);
    }
});

// Actualizar receta de un plato (Reemplazo completo)
app.post('/api/recetas/:platoId', async (req, res) => {
    const { platoId } = req.params;
    const { ingredientes } = req.body; // Array de { insumoId, cantidad }

    try {
        // Ejecutar en transacción
        const result = await prisma.$transaction(async (tx) => {
            // 1. Eliminar receta anterior
            await tx.recetaInsumo.deleteMany({
                where: { platoId: parseInt(platoId) }
            });

            // 2. Insertar nuevos ingredientes si los hay
            if (ingredientes && ingredientes.length > 0) {
                const data = ingredientes.map(ing => ({
                    platoId: parseInt(platoId),
                    insumoId: parseInt(ing.insumoId),
                    cantidad: ing.cantidad
                }));
                await tx.recetaInsumo.createMany({ data });
            }

            // 3. Recalcular costo de producción
            const nuevaReceta = await tx.recetaInsumo.findMany({
                where: { platoId: parseInt(platoId) },
                include: { insumo: true }
            });

            let costoProduccion = 0;
            nuevaReceta.forEach(item => {
                costoProduccion += (item.insumo.precioCompra * item.cantidad);
            });

            // 4. Actualizar costo y margen en el Plato
            const plato = await tx.plato.findUnique({ where: { id: parseInt(platoId) } });

            // Calculamos el margen bruto de ganancia: (Precio Venta - Costo Producción)
            // Podríamos guardarlo como valor o porcentaje. Aquí lo guardamos como número absoluto.
            const margenGanancia = plato.precio - costoProduccion;

            const platoActualizado = await tx.plato.update({
                where: { id: parseInt(platoId) },
                data: {
                    costoProduccion: costoProduccion,
                    margenGanancia: margenGanancia
                }
            });

            return { receta: nuevaReceta, costoProduccion, margenGanancia };
        });

        res.json(result);
    } catch (e) {
        console.error("Error updating recipe:", e);
        res.status(500).json({ error: "Error al actualizar la receta: " + e.message });
    }
});

// Start server

// ==========================================
// 10. Kardex (Movimiento Insumos)
// ==========================================

// Obtener historial del Kardex (opcionalmente filtrado por insumo)
app.get('/api/kardex', async (req, res) => {
    try {
        const { insumoId } = req.query;
        const tenantId = getTenantId(req);
        let whereClause = {
            insumo: {
                restauranteId: tenantId
            }
        };
        if (insumoId) {
            whereClause.insumoId = parseInt(insumoId);
        }

        const movimientos = await prisma.movimientoInsumo.findMany({
            where: whereClause,
            select: {
                id: true,
                insumoId: true,
                tipoMovimiento: true,
                cantidad: true,
                motivo: true,
                fecha: true,
                usuarioId: true,
                insumo: {
                    select: {
                        id: true,
                        nombre: true,
                        unidadMedida: true,
                        precioCompra: true,
                        stock: true
                    }
                },
                usuario: {
                    select: {
                        id: true,
                        nombre: true,
                        rol: true
                    }
                }
            },
            orderBy: {
                fecha: 'desc'
            }
        });

        // Platos anulados sin receta para que figuren como MERMA con 0 insumos en Kardex
        if (!insumoId) {
            const anuladas = await prisma.comanda.findMany({
                where: {
                    restauranteId: tenantId,
                    estado: 'anulada'
                },
                include: {
                    usuario: { select: { id: true, nombre: true, rol: true } },
                    detalles: {
                        include: {
                            plato: {
                                include: {
                                    receta: true
                                }
                            }
                        }
                    }
                },
                orderBy: { id: 'desc' },
                take: 100
            });

            const logsCancelados = await prisma.pedidoCancelado.findMany({
                where: {
                    comandaId: { in: anuladas.map(a => a.id) }
                }
            });
            const logMap = new Map();
            logsCancelados.forEach(l => logMap.set(l.comandaId, l));

            const mermasSinReceta = [];
            anuladas.forEach(c => {
                const cancelLog = logMap.get(c.id);
                c.detalles.forEach(d => {
                    if (!d.plato.receta || d.plato.receta.length === 0) {
                        mermasSinReceta.push({
                            id: `anulada-${c.id}-${d.id}`,
                            insumoId: 0,
                            tipoMovimiento: 'MERMA',
                            cantidad: 0,
                            sinReceta: true,
                            platoNombre: d.plato.nombre,
                            comandaNumero: c.numeroComanda || c.id,
                            motivo: `MERMA Comanda N° ${c.numeroComanda || c.id} · Plato: ${d.plato.nombre}`,
                            fecha: (cancelLog && cancelLog.fecha) ? cancelLog.fecha : c.fecha,
                            usuarioId: c.usuarioId,
                            insumo: {
                                id: 0,
                                nombre: `${d.plato.nombre} (Sin receta)`,
                                unidadMedida: 'unid',
                                precioCompra: 0,
                                stock: 0
                            },
                            usuario: {
                                id: c.usuario?.id || 1,
                                nombre: (cancelLog && cancelLog.usuarioResponsable) ? cancelLog.usuarioResponsable : (c.usuario?.nombre || 'Caja/Admin'),
                                rol: c.usuario?.rol || 'ADMIN'
                            }
                        });
                    }
                });
            });

            // Platos vendidos sin receta para que figuren como VENTA con 0 insumos en Kardex
            const cerradas = await prisma.comanda.findMany({
                where: {
                    restauranteId: tenantId,
                    estado: 'cerrada'
                },
                include: {
                    usuario: { select: { id: true, nombre: true, rol: true } },
                    detalles: {
                        where: { estado: { notIn: ['anulado'] } },
                        include: {
                            plato: {
                                include: {
                                    receta: true
                                }
                            }
                        }
                    }
                },
                orderBy: { id: 'desc' },
                take: 100
            });

            const ventasSinReceta = [];
            cerradas.forEach(c => {
                c.detalles.forEach(d => {
                    if (d.plato && (!d.plato.receta || d.plato.receta.length === 0)) {
                        const comandaNum = c.numeroComanda || c.id;
                        ventasSinReceta.push({
                            id: `venta-sinreceta-${c.id}-${d.id}`,
                            insumoId: 0,
                            tipoMovimiento: 'VENTA',
                            cantidad: 0,
                            sinReceta: true,
                            platoNombre: d.plato.nombre,
                            comandaNumero: comandaNum,
                            motivo: `Venta automática Comanda N° ${comandaNum} · Plato: ${d.plato.nombre}`,
                            fecha: c.fechaCierre || c.updatedAt || c.fecha,
                            usuarioId: c.usuarioId,
                            insumo: {
                                id: 0,
                                nombre: `${d.plato.nombre} (Sin receta)`,
                                unidadMedida: 'unid',
                                precioCompra: 0,
                                stock: 0
                            },
                            usuario: {
                                id: c.usuario?.id || 1,
                                nombre: c.usuario?.nombre || 'Mozo / Caja',
                                rol: c.usuario?.rol || 'CAJERO'
                            }
                        });
                    }
                });
            });

            const todos = [...movimientos, ...mermasSinReceta, ...ventasSinReceta].sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
            return res.json(todos);
        }

        res.json(movimientos);
    } catch (e) {
        console.error("Error fetching kardex:", e);
        res.status(500).json({ error: "Error fetching kardex: " + e.message });
    }
});

// Registrar nuevo movimiento manual en el Kardex (COMPRA, MERMA, TRANSFERENCIA, AJUSTE)
app.post('/api/kardex', async (req, res) => {
    // Desestructurar y excluir el 'id' si viniera heredado del frontend
    const { id, insumoId, tipoMovimiento, cantidad, motivo, usuarioId, ...rest } = req.body;

    try {
        const result = await prisma.$transaction(async (tx) => {
            // Asegurar la persistencia de decimales en Insumos Manuales
            const qtyRaw = Number(parseFloat(cantidad).toFixed(2));
            const incrementEvents = ['COMPRA', 'AJUSTE_POSITIVO'];
            const decrementEvents = ['VENTA', 'MERMA', 'TRANSFERENCIA', 'AJUSTE_NEGATIVO'];

            // Determinar el valor exacto a registrar en Kardex (negativo para salidas)
            let qtyKardex = qtyRaw;
            if (decrementEvents.includes(tipoMovimiento)) {
                qtyKardex = Number((-1 * qtyRaw).toFixed(2));
            }

            // Payload estricto sin ID para evitar P2002 Unique Constraint
            const safePayload = {
                insumoId: parseInt(insumoId),
                tipoMovimiento,
                cantidad: qtyKardex, // Guardar con el signo correcto
                motivo,
                usuarioId: parseInt(usuarioId)
            };

            // 1. Crear el registro del movimiento directamente
            const movimiento = await tx.movimientoInsumo.create({
                data: safePayload
            });

            // 2. Afectar el stock real del insumo correspondiente
            const insumoActual = await tx.insumo.findUnique({ where: { id: parseInt(insumoId) } });

            let nuevoStock = insumoActual.stock;
            if (incrementEvents.includes(tipoMovimiento)) {
                nuevoStock = Number((insumoActual.stock + qtyRaw).toFixed(2));
            } else if (decrementEvents.includes(tipoMovimiento)) {
                nuevoStock = Number((insumoActual.stock - qtyRaw).toFixed(2));
            } else {
                nuevoStock = Number((insumoActual.stock + qtyRaw).toFixed(2));
            }

            const inusmoModificado = await tx.insumo.update({
                where: { id: parseInt(insumoId) },
                data: { stock: nuevoStock }
            });

            return { movimiento, nuevoStock: inusmoModificado.stock };
        });

        res.json(result);
    } catch (e) {
        console.error("Error creating kardex entry:", e);
        res.status(500).json({ error: "Error creating kardex entry: " + e.message });
    }
});

app.get('/api/ping', (req, res) => res.json({ status: 'OK_UPDATED' }));

// GET /api/permisos - Obtener todos los permisos
app.get('/api/permisos', async (req, res) => {
    try {
        const permisos = await prisma.permisoModulo.findMany({
            orderBy: [{ rol: 'asc' }, { modulo: 'asc' }]
        });
        res.json(permisos);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/permisos/:rol - Obtener permisos de un rol específico
app.get('/api/permisos/:rol', async (req, res) => {
    try {
        const { rol } = req.params;
        const permisos = await prisma.permisoModulo.findMany({
            where: { rol }
        });
        res.json(permisos);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// PUT /api/permisos/:rol/:modulo - Actualizar permiso específico
app.put('/api/permisos/:rol/:modulo', async (req, res) => {
    try {
        const { rol, modulo } = req.params;
        const { habilitado } = req.body;

        const permiso = await prisma.permisoModulo.upsert({
            where: { rol_modulo: { rol, modulo } },
            update: { habilitado },
            create: { rol, modulo, habilitado }
        });

        res.json(permiso);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// --- HELPER: ENVÍO DE CORREO MEDIANTE RESEND ---
const sendVerificationEmail = async (to, code) => {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.EMAIL_FROM || 'onboarding@resend.dev';

    // Los códigos solo pueden aparecer en consola durante desarrollo, nunca en producción
    if (process.env.NODE_ENV === 'development' || !process.env.NODE_ENV) {
        console.log(`[EMAIL SIMULATOR] Código de verificación para ${to}: ${code}`);
    }

    if (!apiKey) {
        console.warn('RESEND_API_KEY no está configurada en .env. Saltando envío real de correo.');
        return { success: true, simulated: true };
    }

    try {
        const response = await axios.post('https://api.resend.com/emails', {
            from: from,
            to: to,
            subject: 'Código de verificación de Bunker',
            html: `
                <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
                    <h2 style="color: #d9534f; text-align: center;">Bunker - Sistema de Recuperación</h2>
                    <p>Hola,</p>
                    <p>Has recibido este correo para verificar tu cuenta en Bunker.</p>
                    <div style="background: #f4f4f4; padding: 15px; text-align: center; font-size: 24px; font-weight: bold; letter-spacing: 5px; margin: 20px 0; color: #d9534f;">
                        ${code}
                    </div>
                    <p>Este código es válido por 10 minutos.</p>
                    <p>Si no has solicitado este código, puedes ignorar este correo.</p>
                    <hr style="border: 0; border-top: 1px solid #eee;" />
                    <p style="font-size: 12px; color: #888; text-align: center;">Bunker Restaurant OS &copy; 2026</p>
                </div>
            `
        }, {
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json'
            }
        });
        return { success: true, id: response.data.id };
    } catch (err) {
        const errorData = err.response ? err.response.data : null;
        console.warn('Advertencia en envío con Resend:', errorData || err.message);

        // Si Resend está en modo sandbox de prueba y no permite enviar a terceros,
        // reenviar automáticamente al correo verificado de Resend (jrhector30@gmail.com)
        if (errorData && errorData.statusCode === 403 && to !== 'jrhector30@gmail.com') {
            try {
                console.log(`[RESEND SANDBOX FALLBACK] Reenviando código a jrhector30@gmail.com para el destinatario ${to}`);
                const fallbackResponse = await axios.post('https://api.resend.com/emails', {
                    from: from,
                    to: 'jrhector30@gmail.com',
                    subject: `[Bunker Código] Código de verificación para ${to}`,
                    html: `
                        <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
                            <h2 style="color: #2dd4bf; text-align: center;">Bunker - Código de Seguridad</h2>
                            <p>Este código fue solicitado para la cuenta: <strong>${to}</strong></p>
                            <div style="background: #f4f4f4; padding: 15px; text-align: center; font-size: 26px; font-weight: bold; letter-spacing: 5px; margin: 20px 0; color: #0d0d12;">
                                ${code}
                            </div>
                            <p>Válido por 10 minutos.</p>
                        </div>
                    `
                }, {
                    headers: {
                        'Authorization': `Bearer ${apiKey}`,
                        'Content-Type': 'application/json'
                    }
                });
                return { success: true, fallback: true, id: fallbackResponse.data.id };
            } catch (fallbackErr) {
                console.error('Error en fallback de Resend:', fallbackErr.message);
            }
        }

        // Si estamos en entorno de desarrollo/local, no bloquear al usuario
        return { success: true, simulated: true };
    }
};

const crypto = require('crypto');

// --- ENDPOINTS: ASIGNACIÓN DE CORREO (PROTEGIDOS) ---

app.post('/api/users/:id/assign-email/request', async (req, res) => {
    const { id } = req.params;
    const { correo } = req.body;
    const adminId = req.headers['x-admin-id'];

    try {
        if (!adminId) {
            return res.status(401).json({ error: "No autorizado. Falta identificación de administrador." });
        }
        const requester = await prisma.user.findUnique({ where: { id: parseInt(adminId) } });
        if (!requester || requester.rol !== 'admin') {
            return res.status(403).json({ error: "Acción no permitida. Solo administradores pueden realizar esta acción." });
        }

        const targetUser = await prisma.user.findUnique({ where: { id: parseInt(id) } });
        if (!targetUser || targetUser.rol !== 'admin') {
            return res.status(400).json({ error: "El usuario objetivo no es administrador." });
        }

        if (!correo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) {
            return res.status(400).json({ error: "El formato de correo no es válido." });
        }

        const userId = targetUser.id;
        const now = new Date();

        let recovery = await prisma.passwordRecovery.findUnique({ where: { userId } });
        if (!recovery) {
            recovery = await prisma.passwordRecovery.create({
                data: {
                    userId,
                    codeHash: '',
                    expiresAt: new Date(0)
                }
            });
        }

        if (recovery.blockedUntil && recovery.blockedUntil > now) {
            const waitTime = Math.ceil((recovery.blockedUntil - now) / (1000 * 60));
            return res.status(429).json({ error: `Has alcanzado el límite de solicitudes. Podrás solicitar un nuevo código en ${waitTime} minutos.` });
        }

        const nextSendCount = recovery.sendCount + 1;
        let blockedUntil = recovery.blockedUntil;

        if (nextSendCount >= 3) {
            blockedUntil = new Date(now.getTime() + 30 * 60 * 1000);
        }

        const code = Math.floor(100000 + Math.random() * 900000).toString();
        const salt = bcrypt.genSaltSync(10);
        const codeHash = bcrypt.hashSync(code, salt);
        const expiresAt = new Date(now.getTime() + 10 * 60 * 1000);

        await prisma.passwordRecovery.update({
            where: { userId },
            data: {
                codeHash,
                expiresAt,
                sendCount: nextSendCount >= 3 ? 3 : nextSendCount,
                blockedUntil
            }
        });

        await sendVerificationEmail(correo, code);

        res.json({ success: true, message: "Código enviado correctamente." });
    } catch (err) {
        console.error("Error en assign-email/request:", err);
        res.status(500).json({ error: "No se pudo enviar el código de verificación." });
    }
});

app.post('/api/users/:id/assign-email/verify', async (req, res) => {
    const { id } = req.params;
    const { correo, code } = req.body;
    const adminId = req.headers['x-admin-id'];

    try {
        if (!adminId) {
            return res.status(401).json({ error: "No autorizado. Falta identificación de administrador." });
        }
        const requester = await prisma.user.findUnique({ where: { id: parseInt(adminId) } });
        if (!requester || requester.rol !== 'admin') {
            return res.status(403).json({ error: "Acción no permitida. Solo administradores pueden realizar esta acción." });
        }

        const targetUser = await prisma.user.findUnique({ where: { id: parseInt(id) } });
        if (!targetUser || targetUser.rol !== 'admin') {
            return res.status(400).json({ error: "El usuario objetivo no es administrador." });
        }

        const userId = targetUser.id;
        const now = new Date();

        const recovery = await prisma.passwordRecovery.findUnique({ where: { userId } });
        if (!recovery || !recovery.codeHash) {
            return res.status(400).json({ error: "No se ha solicitado ningún código para este usuario." });
        }

        if (recovery.expiresAt < now) {
            return res.status(400).json({ error: "El código ha expirado." });
        }

        const isMatch = bcrypt.compareSync(code, recovery.codeHash);
        if (!isMatch) {
            return res.status(400).json({ error: "El código ingresado no es correcto." });
        }

        await prisma.user.updateMany({
            where: { rol: 'admin' },
            data: { correo }
        });

        await prisma.passwordRecovery.update({
            where: { userId },
            data: {
                codeHash: '',
                expiresAt: new Date(0),
                sendCount: 0,
                blockedUntil: null,
                resetTokenHash: null,
                resetTokenExpiresAt: null
            }
        });

        res.json({ success: true, message: "Correo asociado correctamente." });
    } catch (err) {
        console.error("Error en assign-email/verify:", err);
        res.status(500).json({ error: "Error en el servidor al verificar el código." });
    }
});

// --- ENDPOINTS: RECUPERACIÓN DE CONTRASEÑA ---

app.post('/api/auth/recover-password/request', async (req, res) => {
    const { usuario, correo } = req.body;

    try {
        if (!usuario && !correo) {
            return res.status(400).json({ error: "Usuario o correo electrónico es requerido." });
        }

        const user = correo
            ? await prisma.user.findFirst({ where: { correo: correo.trim().toLowerCase(), rol: 'admin' } })
            : await prisma.user.findUnique({ where: { usuario } });

        if (!user || user.rol !== 'admin') {
            return res.status(403).json({ error: "Acción no permitida. Este flujo está limitado a administradores." });
        }

        if (!user.correo) {
            return res.status(400).json({ error: "El usuario no tiene un correo electrónico asociado." });
        }

        const userId = user.id;
        const now = new Date();

        let recovery = await prisma.passwordRecovery.findUnique({ where: { userId } });
        if (!recovery) {
            recovery = await prisma.passwordRecovery.create({
                data: {
                    userId,
                    codeHash: '',
                    expiresAt: new Date(0)
                }
            });
        }

        if (recovery.blockedUntil && recovery.blockedUntil > now) {
            const waitTime = Math.ceil((recovery.blockedUntil - now) / (1000 * 60));
            return res.status(429).json({ error: `Has alcanzado el límite de solicitudes. Podrás solicitar un nuevo código en ${waitTime} minutos.` });
        }

        const nextSendCount = recovery.sendCount + 1;
        let blockedUntil = recovery.blockedUntil;

        if (nextSendCount >= 3) {
            blockedUntil = new Date(now.getTime() + 30 * 60 * 1000);
        }

        const code = Math.floor(100000 + Math.random() * 900000).toString();
        const salt = bcrypt.genSaltSync(10);
        const codeHash = bcrypt.hashSync(code, salt);
        const expiresAt = new Date(now.getTime() + 10 * 60 * 1000);

        await prisma.passwordRecovery.update({
            where: { userId },
            data: {
                codeHash,
                expiresAt,
                sendCount: nextSendCount >= 3 ? 3 : nextSendCount,
                blockedUntil
            }
        });

        await sendVerificationEmail(user.correo, code);

        res.json({ success: true, message: "Código enviado correctamente." });
    } catch (err) {
        console.error("Error en recover-password/request:", err);
        res.status(500).json({ error: "Error en el servidor al enviar el código de recuperación." });
    }
});

app.post('/api/auth/recover-password/verify', async (req, res) => {
    const { usuario, correo, code } = req.body;

    try {
        if ((!usuario && !correo) || !code) {
            return res.status(400).json({ error: "Usuario o correo, y el código son requeridos." });
        }

        const user = correo
            ? await prisma.user.findFirst({ where: { correo: correo.trim().toLowerCase(), rol: 'admin' } })
            : await prisma.user.findUnique({ where: { usuario } });

        if (!user || user.rol !== 'admin') {
            return res.status(403).json({ error: "Acción no permitida." });
        }

        const userId = user.id;
        const now = new Date();

        const recovery = await prisma.passwordRecovery.findUnique({ where: { userId } });
        if (!recovery || !recovery.codeHash) {
            return res.status(400).json({ error: "No se ha solicitado ningún código de recuperación." });
        }

        if (recovery.expiresAt < now) {
            return res.status(400).json({ error: "El código ha expirado." });
        }

        const isMatch = bcrypt.compareSync(code, recovery.codeHash);
        if (!isMatch) {
            return res.status(400).json({ error: "El código ingresado no es correcto." });
        }

        const resetToken = crypto.randomUUID();
        const resetTokenHash = bcrypt.hashSync(resetToken, 10);
        const resetTokenExpiresAt = new Date(now.getTime() + 5 * 60 * 1000); // 5 min

        await prisma.passwordRecovery.update({
            where: { userId },
            data: {
                codeHash: '',
                expiresAt: new Date(0),
                resetTokenHash,
                resetTokenExpiresAt
            }
        });

        res.json({ success: true, resetToken, userId: user.id });
    } catch (err) {
        console.error("Error en recover-password/verify:", err);
        res.status(500).json({ error: "Error en el servidor al verificar el código." });
    }
});

app.post('/api/auth/recover-password/reset', async (req, res) => {
    const { userId, correo, resetToken, newPassword } = req.body;

    try {
        if ((!userId && !correo) || !resetToken || !newPassword) {
            return res.status(400).json({ error: "Todos los campos son requeridos." });
        }

        if (newPassword.length < 4) {
            return res.status(400).json({ error: "La contraseña debe tener al menos 4 caracteres." });
        }

        const user = userId 
            ? await prisma.user.findUnique({ where: { id: parseInt(userId) } })
            : await prisma.user.findFirst({ where: { correo: correo.trim().toLowerCase(), rol: 'admin' } });

        if (!user || user.rol !== 'admin') {
            return res.status(403).json({ error: "Acción no permitida." });
        }

        const now = new Date();
        const recovery = await prisma.passwordRecovery.findUnique({ where: { userId: user.id } });

        if (!recovery || !recovery.resetTokenHash || !recovery.resetTokenExpiresAt) {
            return res.status(400).json({ error: "No hay una sesión de recuperación activa." });
        }

        if (recovery.expiresAt < now) {
            return res.status(400).json({ error: "El token de recuperación ha expirado." });
        }

        const isMatch = bcrypt.compareSync(resetToken, recovery.resetTokenHash);
        if (!isMatch) {
            return res.status(400).json({ error: "Token de recuperación inválido o expirado." });
        }

        const hashedPassword = bcrypt.hashSync(newPassword, 10);

        await prisma.user.update({
            where: { id: user.id },
            data: { password: hashedPassword }
        });

        await prisma.passwordRecovery.update({
            where: { userId: user.id },
            data: {
                resetTokenHash: null,
                resetTokenExpiresAt: null,
                sendCount: 0,
                blockedUntil: null
            }
        });

        res.json({ success: true, message: "Contraseña actualizada exitosamente." });
    } catch (err) {
        console.error("Error en recover-password/reset:", err);
        res.status(500).json({ error: "Error en el servidor al restablecer contraseña." });
    }
});

// ==========================================
// --- BUNKER INTELLIGENT VOICE AI (GROQ + ELEVENLABS) ---
// ==========================================

app.post('/api/voice/chat', async (req, res) => {
    try {
        const { message, history = [], attempt = 1, station = 'Caja' } = req.body;
        const tenantId = typeof getTenantId === 'function' ? getTenantId(req) : 1;
        const GROQ_KEY = process.env.GROQ_API_KEY;

        if (!GROQ_KEY) {
            return res.status(500).json({ error: "GROQ_API_KEY no configurada en el servidor." });
        }

        const lower = (message || '').toLowerCase();
        let targetEstacion = station || 'Caja';
        if (lower.includes("cocina") || lower.includes("horno")) {
            targetEstacion = 'Cocina';
        } else if (lower.includes("caja") || lower.includes("bar")) {
            targetEstacion = 'Caja';
        }

        let actionTriggered = null;
        let realDiagnosticContext = "";

        // 1. AUTODIAGNÓSTICO Y AUTOREPARACIÓN DE ESTACIÓN / IMPRESORA
        if (lower.includes("impresora") || lower.includes("imprime") || lower.includes("servidor") || lower.includes("ticket") || lower.includes("cocina") || lower.includes("caja")) {
            try {
                const latido = await prisma.configuracion.findUnique({
                    where: { clave: `estacion_latido_${targetEstacion}` }
                });
                const isServerOnline = latido && (Date.now() - parseInt(latido.valor, 10)) < 15000;

                if (!isServerOnline) {
                    actionTriggered = 'station_offline';
                    realDiagnosticContext += `\n[DIAGNÓSTICO EN TIEMPO REAL DEL SISTEMA]:
- Estación diagnosticada: ${targetEstacion}.
- Estado del servidor: APAGADO / DESCONECTADO (sin señal de latido).
- Solución exacta para el cliente: Debe ir a la computadora de ${targetEstacion} y abrir el acceso directo del escritorio llamado el acceso directo "INICIAR_BUNKER_POS" (sin mencionar extensiones como .vbs ni .bat).
- Regla: NUNCA menciones términos como "vbs", "bunkertray", "scripts" ni "código". Habla como un soporte de servicio al cliente muy amable, indicándole directamente el nombre del archivo "INICIAR_BUNKER_POS" que debe abrir.`;
                } else {
                    // El servidor sí está encendido -> Disparar Auto Recovery en caliente
                    const devices = await prisma.dispositivoRed.findMany({
                        where: { estacion: targetEstacion, restauranteId: tenantId }
                    });
                    const printer = devices.find(d => d.tipo === 'impresora') || devices[0];

                    if (printer) {
                        await prisma.dispositivoRed.update({
                            where: { id: printer.id },
                            data: { ultimoEstado: 'RECOVERING' }
                        });
                        await prisma.configuracion.upsert({
                            where: { clave: 'solicitar_recovery_estacion' },
                            update: { valor: JSON.stringify({ estacion: targetEstacion, accion: 'reparar', deviceId: printer.id }) },
                            create: { clave: 'solicitar_recovery_estacion', valor: JSON.stringify({ estacion: targetEstacion, accion: 'reparar', deviceId: printer.id }) }
                        });
                        actionTriggered = 'printer_recovery';
                        realDiagnosticContext += `\n[DIAGNÓSTICO EN TIEMPO REAL DEL SISTEMA]:
- Estación diagnosticada: ${targetEstacion}.
- Estado del servidor: ENCENDIDO Y ACTIVO.
- Acción ejecutada: Acabas de ejecutar la autorecuperación automática de la impresora en la red local y purgar la cola de pedidos.
- Respuesta al cliente: Confírmale que el servidor de ${targetEstacion} sí está activo y dile con entusiasmo que ya ejecutaste la autoreparación para reconectar la impresora de comandas. Pídele que confirme si sale el ticket de prueba en unos segundos.`;
                    } else {
                        realDiagnosticContext += `\n[DIAGNÓSTICO EN TIEMPO REAL DEL SISTEMA]: El servidor de ${targetEstacion} está activo, pero no figura ninguna impresora vinculada en el sistema. Indícale que debe vincularla desde el panel de dispositivos.`;
                    }
                }
            } catch (diagErr) {
                console.warn("[VoiceAI] Error en diagnóstico de estación:", diagErr.message);
            }
        }

        // 2. AUTODIAGNÓSTICO DE CAJA Y ARQUEO / DESCUADRE
        if (lower.includes("descuadre") || lower.includes("caja") || lower.includes("arqueo") || lower.includes("plata") || lower.includes("dinero") || lower.includes("sobra") || lower.includes("falta")) {
            try {
                const lastArqueo = await prisma.arqueo.findFirst({
                    where: { restauranteId: tenantId },
                    orderBy: { id: 'desc' }
                });
                const anuladasCount = await prisma.comanda.count({
                    where: { restauranteId: tenantId, estado: 'anulada' }
                });

                actionTriggered = 'cashier_audit';
                realDiagnosticContext += `\n[DIAGNÓSTICO EN TIEMPO REAL DEL SISTEMA]:
- Módulo de Caja auditado. Estado actual: ${lastArqueo ? lastArqueo.estado : 'sin turno abierto'}.
- Fondo de apertura registrado: S/. ${lastArqueo ? (lastArqueo.montoInicial || 0).toFixed(2) : '0.00'}.
- Comandas anuladas registradas: ${anuladasCount}.
- Respuesta al cliente: Explícale en palabras sencillas que las diferencias en arqueo suelen ocurrir por comandas anuladas donde no se devolvió el efectivo, o pagos recibidos por Yape o tarjeta que se marcaron por error como efectivo. Aconséjale ingresar a la pantalla de Caja para conciliar el desglose de métodos de pago.`;
            } catch (cashErr) {
                console.warn("[VoiceAI] Error en auditoría de caja:", cashErr.message);
            }
        }

        
        // 3. GENERACIÓN REAL DE TICKET DE PRUEBA FÍSICO
        const isPrintTest = lower.includes("ticket") || lower.includes("prueba") || lower.includes("imprime") || lower.includes("repara");
        if (isPrintTest) {
            try {
                let printEstacion = targetEstacion;
                const activeDevice = await prisma.dispositivoRed.findFirst({
                    where: { estacion: printEstacion, activo: true }
                });
                if (!activeDevice) {
                    printEstacion = 'Caja'; // Redirigir a Caja si en Cocina no hay impresora física activa
                }

                const ticketPayload = {
                    type: 'ticket',
                    tipoComprobante: 'TICKET DE PRUEBA',
                    restauranteNombre: 'BUNKER RESTOBAR',
                    items: [
                        { cantidad: 1, precio: 0, nombre: 'AUTODIAGNOSTICO HARDWARE' },
                        { cantidad: 1, precio: 0, nombre: `ESTACION: ${targetEstacion.toUpperCase()}` },
                        { cantidad: 1, precio: 0, nombre: 'ENLACE FISICO OPERACIONAL' }
                    ],
                    total: 0
                };

                const createdTicket = await prisma.ticketPendiente.create({
                    data: {
                        mesa_id: 'PRUEBA',
                        mozo: 'Búnker Voice AI',
                        contenido: ticketPayload,
                        impreso: false,
                        estacion: printEstacion,
                        restauranteId: tenantId
                    }
                });
                actionTriggered = 'print_test_sent';
                realDiagnosticContext += `\n[ACCIÓN FÍSICA EJECUTADA CON ÉXITO]: Acabas de enviar el ticket de prueba físico (#${createdTicket.id}) a la impresora térmica de ${printEstacion}. Dile al cliente con entusiasmo y total seguridad que el ticket de prueba ya está saliendo por la impresora para que lo revise físicamente.`;
                console.log(`✅ [VoiceAI] Ticket de prueba físico #${createdTicket.id} insertado para estación ${printEstacion}!`);
            } catch (ticketErr) {
                console.error("[VoiceAI] Error al crear ticket físico:", ticketErr.message);
            }
        }

        const isLastAttempt = attempt >= 3;
        const systemPrompt = `Eres el Agente Inteligente de Autodiagnóstico y Autoreparación de Búnker POS.
Tu función principal es DIAGNOSTICAR y REPARAR los problemas del restaurante por ti mismo en tiempo real, para que los clientes no tengan que depender de un asesor físico.

REGLAS DE ORO:
1. Lenguaje para Clientes: Está TERMINANTEMENTE PROHIBIDO usar tecnicismos como "vbs", "bunkertray", "scripts", "spooler" o "código". Habla en lenguaje de restaurante cálido, humano y comprensible.
2. Si un archivo debe abrirse, di exactamente su nombre comercial claro: "INICIAR_BUNKER_POS".
3. Longitud: Máximo 2 a 3 oraciones (menos de 45 palabras). Debe sonar natural, seguro y profesional al hablarse por voz.
4. Intento actual: ${attempt} de 3.
${isLastAttempt ? 'CRÍTICO: Este es el intento número 3. Concluye diciendo calmadamente que para no retrasar el turno del restaurante, vas a transferir la llamada de inmediato con el asesor técnico en WhatsApp.' : ''}
${realDiagnosticContext ? realDiagnosticContext : 'Si no hay falla detectada, ofrece asistencia y pregunta en qué más puedes ayudar.'}`;

        const messages = [
            { role: 'system', content: systemPrompt },
            ...history.slice(-4),
            { role: 'user', content: message }
        ];

        const groqRes = await axios.post('https://api.groq.com/openai/v1/chat/completions', {
            model: 'qwen/qwen3.8-27b',
            messages,
            max_tokens: 120,
            temperature: 0.5
        }, {
            headers: {
                'Authorization': `Bearer ${GROQ_KEY}`,
                'Content-Type': 'application/json'
            },
            timeout: 8000
        });

        const reply = groqRes.data.choices[0].message.content.trim();
        const shouldEscalate = isLastAttempt || lower.includes("humano") || lower.includes("asesor") || lower.includes("persona");

        res.json({
            reply,
            shouldEscalate,
            actionTriggered,
            attempt
        });
    } catch (err) {
        console.error("Error en /api/voice/chat:", err.response ? err.response.data : err.message);
        res.status(500).json({
            error: "Error procesando con Groq",
            reply: "He tenido un pequeño inconveniente de red con la central. Por favor, repíteme tu consulta.",
            shouldEscalate: false
        });
    }
});

app.post('/api/voice/speak', async (req, res) => {
    try {
        const { text, voiceId } = req.body;
        const ELEVEN_KEY = process.env.ELEVENLABS_API_KEY;
        // Default to Bella (hpp4J3VqNfWAUOO0d1Us) - warm, professional, patient female voice
        const TARGET_VOICE = voiceId || process.env.ELEVENLABS_VOICE_ID || 'hpp4J3VqNfWAUOO0d1Us';

        if (!ELEVEN_KEY || !text) {
            return res.status(400).json({ fallback: true, error: "Datos insuficientes o API key no configurada." });
        }

        const elevenRes = await axios.post(
            `https://api.elevenlabs.io/v1/text-to-speech/${TARGET_VOICE}`,
            {
                text: text,
                model_id: "eleven_multilingual_v2",
                voice_settings: {
                    stability: 0.65,
                    similarity_boost: 0.85,
                    style: 0.2
                }
            },
            {
                headers: {
                    'xi-api-key': ELEVEN_KEY,
                    'Content-Type': 'application/json'
                },
                responseType: 'arraybuffer',
                timeout: 10000
            }
        );

        res.set({
            'Content-Type': 'audio/mpeg',
            'Content-Length': elevenRes.data.length
        });
        res.send(Buffer.from(elevenRes.data));
    } catch (err) {
        console.warn("[VoiceAI] ElevenLabs TTS falló o excedió cuota, activando fallback nativo:", err.response ? err.response.data : err.message);
        res.status(200).json({ fallback: true });
    }
});


// --- SERVER START & BOOT CLEANUP ---
const runBootCleanup = async () => {
    try {
        console.log("=== RUNNING BOOT CLEANUP ===");
        // 1. Find tables that are 'libre' but might have hanging non-archived comandas
        const libres = await prisma.mesa.findMany({ where: { estado: 'libre' } });
        for (const mesa of libres) {
            // Find open comandas for this 'libre' table
            const hanging = await prisma.comanda.findMany({
                where: { mesaId: mesa.id, estado: { notIn: ['anulada', 'cerrada'] } }
            });
            for (const com of hanging) {
                console.log(`[CLEANUP] Anulando comanda fantasma ID ${com.id} en Mesa ${mesa.numero} (está libre)`);
                await prisma.comanda.update({ where: { id: com.id }, data: { estado: 'anulada' } });

                // Anular detalles vivos
                await prisma.detalleComanda.updateMany({
                    where: { comandaId: com.id, estado: { notIn: ['anulado', 'entregado'] } },
                    data: { estado: 'anulado' }
                });
            }
        }
        console.log("=== BOOT CLEANUP COMPLETE ===");
    } catch (e) {
        console.error("Boot Cleanup Error:", e);
    }
};

// Condicionar el app.listen para que SOLO se ejecute en desarrollo local
if (process.env.NODE_ENV !== 'production') {
    const PORT = process.env.PORT || 3000;
    app.listen(PORT, () => {
        console.log(`🚀 Servidor backend corriendo en http://localhost:${PORT}`);
        
        // --- RECICLAR E INICIAR SERVIDOR DE IMPRESIÓN EN SEGUNDO PLANO ---
        const spawnPrinterServer = () => {
            try {
                const { spawn } = require('child_process');
                const printerScript = path.join(__dirname, '..', 'printer-server', 'server.js');
                const fs = require('fs');
                
                if (fs.existsSync(printerScript)) {
                    console.log("⚙️  Iniciando servidor de impresión local en segundo plano...");
                    const child = spawn('node', [printerScript], {
                        detached: true,
                        stdio: 'ignore',
                        env: { ...process.env, STATION_ID: process.env.STATION_ID || 'Caja' }
                    });
                    child.unref();
                    console.log(`✅ Servidor de impresión local iniciado en segundo plano (Estación: ${process.env.STATION_ID || 'Caja'}).`);
                }
            } catch (e) {
                console.error("❌ Error al iniciar el servidor de impresión en segundo plano:", e);
            }
        };

        const { exec } = require('child_process');
        exec('netstat -ano | findstr :19999', (err, stdout, stderr) => {
            if (stdout) {
                const lines = stdout.split('\n').filter(line => line.trim().length > 0);
                let killed = false;
                lines.forEach(line => {
                    const parts = line.trim().split(/\s+/);
                    const pid = parts[parts.length - 1];
                    if (pid && pid !== '0' && !killed) {
                        killed = true; // matar solo una vez
                        console.log(`⚙️  Cerrando instancia fantasma anterior del servidor de impresión (PID: ${pid})...`);
                        exec(`taskkill /f /pid ${pid}`, () => {
                            // Esperar un instante y levantar la nueva
                            setTimeout(spawnPrinterServer, 500);
                        });
                    }
                });
                if (!killed) {
                    spawnPrinterServer();
                }
            } else {
                spawnPrinterServer();
            }
        });
    });
}

// EXPORTACIÓN CRÍTICA PARA EL ENTORNO SERVERLESS DE VERCEL
module.exports = app;
