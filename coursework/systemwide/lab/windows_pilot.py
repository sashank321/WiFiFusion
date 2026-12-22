import json
import ntpath
import secrets
import shutil
import subprocess
import tempfile
from functools import partial
from pathlib import Path

from .routed_lab import APP_V4, APP_V6, ROLES, RoutedLab
from .run import DIRECT_ORIGIN, ORIGIN_V4, ORIGIN_V6, lab_arguments, require, run, run_lab
from .windows_lab import ROOT, WindowsLab, event_lines, windows_path


PEER_SCRIPT = ROOT / "systemwide" / "windows" / "routed_peer.ps1"
APP_ROUTES = (f"{APP_V4}/32", f"{APP_V6}/128")
ORIGIN_ROUTES = (f"{ORIGIN_V4}/32", f"{ORIGIN_V6}/128")


def peer_command(*options):
    return ("pwsh.exe", "-NoProfile", "-NonInteractive", "-File", windows_path(PEER_SCRIPT), *options)


def profile_text(private, server_public, endpoint):
    return (f"[Interface]\nPrivateKey = {private}\nAddress = {', '.join(APP_ROUTES)}\nMTU = 1280\n"
            f"[Peer]\nPublicKey = {server_public}\nAllowedIPs = {', '.join(ORIGIN_ROUTES)}\nEndpoint = {endpoint}\n")


class WindowsPilot(RoutedLab):
    def __init__(self, glorytun, directory, report, *, emulate):
        super().__init__(glorytun, directory, report)
        self.emulate = emulate
        self.peer_process = None
        self.peer_stop = self.directory / "stop-native-peer"
        self.peer_log = "windows-routed-peer.log"

    def keypair(self, directory, role):
        private = run(self.wg, "genkey")
        path = Path(directory) / role
        path.touch(mode=0o600, exist_ok=False)
        path.write_text(private + "\n", encoding="ascii")
        return path, private, run(self.wg, "pubkey", input=private + "\n")

    def start_client_access(self):
        self.report["wireguard"] = run(self.wg, "--version")
        with tempfile.TemporaryDirectory(prefix="fdbt-wireguard-pilot-") as directory:
            server_key, _, server_public = self.keypair(directory, "server")
            app_key, app_private, app_public = self.keypair(directory, "app")
            port = self.setup_device("client", "198.18.11.1", "2001:db8:11::1", server_key, publish_on_host=True)
            self.cmd("client", self.wg, "set", ROLES["client"], "peer", app_public,
                     "allowed-ips", ",".join(APP_ROUTES))
            self.add_wireguard_routes("client", *APP_ROUTES)
            self.forward_routed_client()
            self.report["routed_lab_destination_prefixes"] = list(ORIGIN_ROUTES)
            self.report["wireguard_udp_endpoint"] = f"{self.guest_address}:{port}"
            profile = profile_text(app_private, server_public, self.report["wireguard_udp_endpoint"])
            validation = json.loads(run(*peer_command("-Validate", "-Gateway", self.guest_address), input=profile))
            require(validation.get("kind") == "configuration_valid" and validation.get("destinations") == list(ORIGIN_ROUTES),
                    "Windows rejected the generated lab profile")
            self.report["windows_profile_validation"] = validation
            if self.emulate:
                self.start_emulated_peer(directory, app_key, profile)
            else:
                self.start_native_peer(profile)

    def start_emulated_peer(self, directory, app_key, profile):
        strip_tool = shutil.which("wg-quick") or str(Path(self.wg).with_name("wg-quick"))
        require(Path(strip_tool).is_file(), "wg-quick is needed to parse the generated pilot profile")
        config = Path(directory) / "fdbt.conf"
        config.touch(mode=0o600, exist_ok=False)
        config.write_text(profile, encoding="ascii")
        stripped = Path(directory) / "wireguard.conf"
        stripped.touch(mode=0o600, exist_ok=False)
        stripped.write_text(run(strip_tool, "strip", str(config)) + "\n", encoding="ascii")
        self.setup_device("routed", APP_V4, APP_V6, app_key, publish_on_host=True)
        subprocess.run(self.in_ns("routed", self.wg, "setconf", ROLES["routed"], str(stripped)),
                       check=True, stderr=subprocess.DEVNULL)
        prefixes = self.cmd("routed", self.wg, "show", ROLES["routed"], "allowed-ips").split()[1:]
        require(prefixes == list(ORIGIN_ROUTES), f"Unexpected peer origin routes: {prefixes}")
        self.add_wireguard_routes("routed", *prefixes)
        for family in ("-4", "-6"):
            require(not self.cmd("routed", "ip", family, "route", "show", "default"),
                    "The pilot installed a default route")

    def start_native_peer(self, profile):
        self.start_ingress("baseline", DIRECT_ORIGIN)
        tunnel_name = "fdbt" + secrets.token_hex(4)
        signal = ntpath.join(windows_path(self.directory), self.peer_stop.name)
        self.peer_process = self.start_process(peer_command("-Run", "-Gateway", self.guest_address,
                                                           "-StopSignal", signal, "-TunnelName", tunnel_name),
                                               logfile=self.peer_log, stdin=subprocess.PIPE, text=True)
        with self.peer_process.stdin as input_stream:
            input_stream.write(profile)
        ready = self.ready_event(self.peer_process, self.peer_log, seconds=40)
        require(ready.get("destinations") == list(ORIGIN_ROUTES) and ready.get("defaultRoutesMatched"),
                "The Windows pilot routes did not match the test scope")
        self.report["windows_routed_interface"] = ready

    def client_version(self):
        if self.emulate:
            return super().client_version()
        return WindowsLab.client_version(self)

    def download_command(self, label, address, role, destination):
        if self.emulate:
            return super().download_command(label, address, role, destination)
        if role == "baseline":
            return WindowsLab.download_command(self, label, address, role, destination)
        target = f"[{address}]" if ":" in address else address
        return self.curl_command("curl.exe", label, (target, 8443), windows_path(self.directory / "origin.crt"),
                                 ntpath.join(windows_path(self.directory), destination.name))

    def udp_echo(self, address, role="routed"):
        if self.emulate:
            return super().udp_echo(address, role)
        event = json.loads(run(*peer_command("-UdpProbe", address), stderr=subprocess.DEVNULL))
        return str(event.get("bytes") == 1200)

    def exercise(self, trials):
        self.report["pilot_client"] = "linux-profile-validation" if self.emulate else "native-windows"
        preflight = json.loads(run(*peer_command("-Preflight")))
        self.report["windows_preflight"] = preflight
        if self.emulate:
            require(shutil.which("curl"), "The Linux curl executable is required")
        else:
            require(preflight["elevated"] and preflight["wireguardInstalled"],
                    "The native pilot needs WireGuard for Windows and an elevated Windows PowerShell session")
        WindowsLab.exercise(self, trials)
        self.record_wireguard("routed" if self.emulate else "client")

    def stop(self):
        try:
            if self.peer_process is not None:
                self.peer_stop.touch()
                try:
                    status = self.peer_process.wait(timeout=55)
                except subprocess.TimeoutExpired:
                    # Let the Windows peer finish uninstalling its own service after the lab exits.
                    self.processes.remove(self.peer_process)
                    raise RuntimeError("The Windows helper is still waiting for the lab tunnel to stop.") from None
                events = event_lines(self.directory / self.peer_log)
                self.report["windows_peer_events"] = events
                result = any(event.get("kind") == "cleaned" and event.get("defaultRoutesMatched") for event in events)
                self.report["windows_peer_cleanup_verified"] = status == 0 and result
                if not result or status != 0:
                    raise RuntimeError("Windows tunnel cleanup or route restoration could not be verified.")
        finally:
            super().stop()


def main():
    parser = lab_arguments()
    parser.add_argument("--emulate", action="store_true", help="Test the generated Windows profile with Linux WireGuard.")
    args = parser.parse_args()
    run_lab(args, partial(WindowsPilot, emulate=args.emulate), windows=True)


if __name__ == "__main__":
    main()
