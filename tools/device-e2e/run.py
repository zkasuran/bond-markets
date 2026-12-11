#!/usr/bin/env python3
"""Run the APK in a fresh copy of an AVD hardware profile and keep the device evidence."""
import argparse
from contextlib import ExitStack, contextmanager
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import tempfile
from urllib.parse import urlsplit
from urllib.request import urlopen

from device import Device, wait_for
from flows import Flows

ROOT = Path(__file__).resolve().parents[2]
WALLET_URL = ('https://github.com/solana-mobile/mobile-wallet-adapter/releases/download/'
              '%40solana-mobile/wallet-standard-mobile%400.7.2/fakewallet-v1-release.apk')
WALLET_SHA = '62e7e86bac175702d4517c15574caabb776eae250c790e6476666b9c5329eab4'
STEPS = [
    ('identity', None), ('authorize', 'identity'), ('binding_prompt', 'authorize'), ('bound', 'binding_prompt'),
    ('onboarding', 'bound'), ('token', 'onboarding'), ('safety', 'token'), ('call_prompt', 'safety'),
    ('call_signed', 'call_prompt'), ('alert_rule', 'token'), ('notification', 'alert_rule'),
    ('open_alert', 'notification'), ('widget', 'onboarding'), ('no_crash', None),
]


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def wallet_apk(path, scratch):
    if not path:
        path = scratch / 'fakewallet.apk'
        with urlopen(WALLET_URL, timeout=60) as reply, path.open('xb') as output:
            shutil.copyfileobj(reply, output)
    if digest(path) != WALLET_SHA:
        raise ValueError('Fake Wallet APK does not match the pinned upstream release')
    return path


@contextmanager
def process(args, **options):
    proc = subprocess.Popen(args, **options)
    try:
        yield proc
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=25)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
        if proc.stdin:
            proc.stdin.close()


def port_available(port):
    with socket.socket() as probe:
        try:
            probe.bind(('127.0.0.1', port))
        except OSError:
            return None
        return probe.getsockname()[1]


@contextmanager
def emulator(avd, scratch):
    sdk = Path(os.environ['ANDROID_HOME'])
    adb = sdk / 'platform-tools/adb'
    profiles = Path(os.environ.get('ANDROID_AVD_HOME', Path.home() / '.android/avd'))
    home = scratch / 'home'
    avds = home / '.android/avd'
    avd_dir = avds / f'{avd}.avd'
    avd_dir.mkdir(parents=True)
    # Copy only the hardware profile. The system image supplies blank user data.
    shutil.copyfile(profiles / f'{avd}.avd/config.ini', avd_dir / 'config.ini')
    (avds / f'{avd}.ini').write_text(f'avd.ini.encoding=UTF-8\npath={avd_dir}\n')
    runtime = scratch / 'runtime'
    runtime.mkdir(mode=0o700)
    adb_port = port_available(0)
    env = {**os.environ, 'HOME': str(home), 'ANDROID_AVD_HOME': str(avds),
           'ANDROID_USER_HOME': str(home / '.android'), 'ANDROID_EMULATOR_HOME': str(home / '.android'),
           'ANDROID_ADB_SERVER_PORT': str(adb_port), 'ADB_SERVER_SOCKET': f'tcp:127.0.0.1:{adb_port}',
           'XDG_RUNTIME_DIR': str(runtime), 'TMPDIR': str(scratch), 'PATH': f'{adb.parent}:{os.environ["PATH"]}'}
    with ExitStack() as stack:
        log = stack.enter_context((scratch / 'android.log').open('w'))
        # adb accepts a host for client connections but expects tcp:PORT for its listener (loopback by default).
        server = stack.enter_context(process([adb, '-L', f'tcp:{adb_port}', 'server', 'nodaemon'],
                                             env=env, stdout=log, stderr=log))

        def adb_ready():
            if server.poll() is not None:
                raise RuntimeError('Private adb server exited')
            return not port_available(adb_port)

        wait_for(adb_ready, 'the private adb server')
        # Use the port actually assigned by the emulator, even when another AVD is starting.
        with socket.socket() as report:
            report.bind(('127.0.0.1', 0))
            report.listen(1)
            report.settimeout(60)
            emu = stack.enter_context(process([sdk / 'emulator/emulator', '-avd', avd,
                                               '-report-console', f'tcp:{report.getsockname()[1]}',
                                               '-no-window', '-no-audio', '-no-snapshot', '-no-snapshot-save', '-no-metrics',
                                               '-no-boot-anim', '-gpu', 'swiftshader_indirect', '-cores', '2', '-memory', '2048'],
                                              env=env, stdout=log, stderr=log))
            connection, _ = report.accept()
            with connection:
                connection.settimeout(5)
                port = int(connection.recv(32).strip())
        device = Device(adb, adb_port, f'emulator-{port}', env)

        def booted():
            if emu.poll() is not None:
                raise RuntimeError('Emulator exited before boot: ' + (scratch / 'android.log').read_text()[-500:])
            try:
                return device.shell('getprop', 'sys.boot_completed') == '1'
            except subprocess.CalledProcessError:
                return False

        wait_for(booted, 'Android boot completion', 300)
        device.key('KEYCODE_WAKEUP')
        device.shell('wm', 'dismiss-keyguard')
        yield device


def write_report(report, out):
    (out / 'results.json').write_text(json.dumps(report, indent=2) + '\n')
    passed = sum(s['status'] == 'pass' for s in report['steps'])
    blockhash = ('a current blockhash from Solana devnet' if report['readDevnet'] else 'a fixture blockhash')
    lines = ['# Android device run', '', f'{passed} of {len(STEPS)} device checks passed on {report["avd"]} '
             f'(Android {report["android"]}, API {report["api"]}).', '',
             'The APK used Mobile Wallet Adapter with Solana Mobile Fake Wallet. Market responses replay the '
             f'recorded Coingecko fixtures through the local Bond server. The call uses {blockhash} on '
             'the devnet signing path. Fake Wallet simulates submission. The notification uses two recorded '
             'prices and an expedited Android background job.', '',
             '| Step | Result | Observation | Device screenshot |', '| --- | --- | --- | --- |']
    for index, step in enumerate(report['steps'], start=1):
        shot = f'[PNG]({step["screenshot"]})' if step['screenshot'] else ''
        detail = step['detail'].replace('|', '\\|').replace('\n', ' ')
        lines.append(f'| {index}. {step["step"].replace("_", " ")} | {step["status"]} | {detail} | {shot} |')
    lines.extend(['', f'APK SHA-256: `{report["apkSha256"]}`.', '',
                  '[Machine-readable results](results.json) · [Run the test](../../../tools/device-e2e/)'])
    if (out / 'signed-call.json').is_file():
        lines.append(' · [Signed memo evidence](signed-call.json)')
    (out / 'README.md').write_text('\n'.join(lines) + '\n')


def drive(apk, wallet, avd, device, scratch, out, read_devnet=False):
    state = scratch / 'fixture'
    state.mkdir()
    env = {'PATH': os.environ['PATH'], 'HOME': str(scratch), 'DATA_DIR': str(state),
           'TMPDIR': str(scratch), 'SYNC_ALLOW_MISSING_ORIGIN': '1', 'DEVICE_READ_DEVNET': '1' if read_devnet else '0'}
    node = ['node', '--import', (ROOT / 'server/node_modules/tsx/dist/loader.mjs').as_uri(),
            ROOT / 'tools/device-e2e/fixture-server.mts']
    with (state / 'server.log').open('w') as log, process(node, env=env, cwd=state, stdin=subprocess.PIPE,
                                                          stdout=log, stderr=log, text=True) as server:
        def listening():
            if server.poll() is not None:
                raise RuntimeError('Fixture server exited: ' + (state / 'server.log').read_text()[-600:])
            return (state / 'listening').exists()

        wait_for(listening, 'the local Bond server')
        url = (state / 'listening').read_text()
        port = urlsplit(url).port
        # Check the emulator's host alias. Bearer-authenticated requests use the app's loopback policy.
        def host_reachable():
            try:
                health = device.shell('sh', '-c', f'printf "GET /health HTTP/1.0\\r\\n\\r\\n" | nc -w 5 -W 5 10.0.2.2 {port}')
                return '200 OK' in health and '{"ok":true}' in health
            except subprocess.CalledProcessError:
                return False  # Network setup can finish after the launcher appears.

        wait_for(host_reachable, '/health through the Android host alias 10.0.2.2', 120)
        device.run('reverse', 'tcp:8080', f'tcp:{port}')
        for pkg in (wallet, apk):
            if 'Success' not in device.run('install', '-r', pkg, timeout=180):
                raise RuntimeError(f'Install failed: {pkg.name}')
        device.run('logcat', '-b', 'crash', '-c')
        flow = Flows(device, server, state, out)
        report = {'ranAt': datetime.now(timezone.utc).isoformat(), 'avd': avd, 'readDevnet': read_devnet,
                  'android': device.shell('getprop', 'ro.build.version.release'),
                  'api': device.shell('getprop', 'ro.build.version.sdk'), 'apkSha256': digest(apk),
                  'fakeWalletSha256': digest(wallet), 'steps': []}
        passed = set()
        for n, (name, prerequisite) in enumerate(STEPS, start=1):
            status, screenshot = 'skipped', None
            if prerequisite and prerequisite not in passed:
                detail = f'Requires {prerequisite}.'
            else:
                try:
                    detail = getattr(flow, name)()
                    status = 'pass'
                except (RuntimeError, ValueError, KeyError, OSError, subprocess.SubprocessError) as err:
                    status, detail = 'fail', str(err)
                screenshot = f'{n:02}-{name.replace("_", "-")}.png'
                device.shot(out / screenshot)
                if status == 'pass':
                    passed.add(name)
            print(f'{status.upper()} {name}: {detail}', flush=True)
            report['steps'].append(dict(step=name, status=status, detail=detail, screenshot=screenshot))
            write_report(report, out)
        server.stdin.write('stop\n')
        server.stdin.flush()
        server.wait(timeout=20)
        return len(passed) == len(STEPS)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apk', type=Path, required=True)
    parser.add_argument('--wallet-apk', type=Path, help='Pinned upstream APK, downloaded if omitted')
    parser.add_argument('--read-devnet', action='store_true', help='Sign against a current public devnet blockhash without broadcasting')
    parser.add_argument('--avd', default='bond-mafia-35', choices=['bond-mafia-35'])
    parser.add_argument('--out', type=Path, required=True, help='New or empty evidence directory')
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    if any(args.out.iterdir()):
        parser.error('--out must be empty to keep evidence from different runs separate')
    def interrupt(signum, frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupt)
    with tempfile.TemporaryDirectory(prefix='bond-device-') as temp:
        scratch = Path(temp)
        wallet = wallet_apk(args.wallet_apk, scratch)
        with emulator(args.avd, scratch) as device:
            return 0 if drive(args.apk.resolve(), wallet.resolve(), args.avd, device, scratch, args.out, args.read_devnet) else 1


if __name__ == '__main__':
    raise SystemExit(main())
