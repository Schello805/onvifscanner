const fs = require('node:fs');
const path = require('node:path');

function claimCaptureOwner(directory = process.cwd()) {
  const filename = path.join(directory, 'data', 'capture-owner.pid');
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(filename, String(process.pid), { flag: 'wx', mode: 0o600 });
      return () => { try { if (fs.readFileSync(filename, 'utf8') === String(process.pid)) fs.unlinkSync(filename); } catch {} };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const pid = Number(fs.readFileSync(filename, 'utf8'));
      if (!Number.isInteger(pid) || pid <= 0) throw new Error('Ungültige Aufnahme-Sperre; capture-owner.pid nach Prüfung manuell entfernen.');
      try { process.kill(pid, 0); }
      catch (probeError) {
        if (probeError.code === 'ESRCH') { fs.unlinkSync(filename); continue; }
      }
      throw new Error(`Ein Aufnahme-Dienst läuft bereits (PID ${pid}). ONVIF_CAPTURE_EXTERNAL prüfen.`);
    }
  }
  throw new Error('Aufnahme-Sperre konnte nicht übernommen werden.');
}
module.exports = { claimCaptureOwner };
