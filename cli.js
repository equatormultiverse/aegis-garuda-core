const baseUrl = process.env.BEACON_URL || 'http://127.0.0.1:8787';
const [,, cmd, ...args] = process.argv;

try {
  if (cmd === 'status' || !cmd) {
    const res = await fetch(`${baseUrl}/status`);
    const data = await res.json();
    console.log(JSON.stringify(data, null, 2));
  } else if (cmd === 'peers') {
    if (args[0] === 'add' && args[1]) {
      const res = await fetch(`${baseUrl}/peers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ peer: args[1] })
      });
      console.log(JSON.stringify(await res.json(), null, 2));
    } else {
      const res = await fetch(`${baseUrl}/peers`);
      console.log(JSON.stringify(await res.json(), null, 2));
    }
  } else if (cmd === 'mission') {
    const rawJson = args.join(' ') || '{"goal":"Cek Status Cepat","techDiag":{"check":true}}';
    const res = await fetch(`${baseUrl}/mission`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawJson
    });
    const data = await res.json();
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log('Perintah: node cli.js status | peers [add <url>] | mission \'{"goal":"..."}\'');
  }
} catch (err) {
  console.error(`Gagal terhubung ke ${baseUrl}. Pastikan "node daemon.js" sedang berjalan.`);
  console.error('Detail:', err.cause?.code || err.message);
  process.exit(1);
}
