import { once } from 'node:events';
import dgram from 'node:dgram';

const [localAddress, relayAddress, relayPort] = process.argv.slice(2);
const ingress = dgram.createSocket('udp4');
const wsl = dgram.createSocket('udp4');
let tunnelPeer;

try {
    ingress.bind(0, '127.0.0.1');
    await once(ingress, 'listening');
    wsl.bind(0, localAddress);
    await once(wsl, 'listening');
    wsl.connect(Number(relayPort), relayAddress);
    await once(wsl, 'connect');
    ingress.on('message', (bytes, peer) => {
        tunnelPeer ??= peer;
        if (peer.address === tunnelPeer.address && peer.port === tunnelPeer.port) wsl.send(bytes);
    });
    wsl.on('message', bytes => {
        if (tunnelPeer) ingress.send(bytes, tunnelPeer.port, tunnelPeer.address);
    });
    const ready = new Promise(resolve => process.stdin.once('end', resolve));
    process.stdin.resume();
    console.log(JSON.stringify({ kind: 'ready', listen: [ingress.address().address, ingress.address().port] }));
    await ready;
} finally {
    for (const socket of [ingress, wsl]) {
        try { socket.close(); }
        catch (error) { if (error.code !== 'ERR_SOCKET_DGRAM_NOT_RUNNING') throw error; }
    }
}
