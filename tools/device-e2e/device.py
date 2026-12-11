"""Drive a single named emulator through Android's accessibility tree."""
import re
import shlex
import subprocess
import time
import xml.etree.ElementTree as ET


def wait_for(read, description, timeout=45):
    deadline = time.monotonic() + timeout
    while True:
        value = read()
        if value:
            return value
        if time.monotonic() >= deadline:
            raise RuntimeError(f'Timed out waiting for {description}')
        time.sleep(0.35)


class Device:
    def __init__(self, adb, port, serial, env):
        self.command = [str(adb), '-P', str(port), '-s', serial]
        self.env = env

    def run(self, *args, timeout=40, binary=False):
        reply = subprocess.run([*self.command, *map(str, args)], capture_output=True,
                               timeout=timeout, env=self.env, check=True)
        return reply.stdout if binary else reply.stdout.decode().strip()

    def shell(self, *args):
        return self.run('shell', shlex.join(list(map(str, args))))

    def nodes(self):
        # dump prints a status line after the XML and can race an activity switch.
        try:
            raw = self.run('exec-out', 'uiautomator', 'dump', '/dev/tty', timeout=18)
            start, end = raw.find('<hierarchy'), raw.rfind('</hierarchy>')
            if start >= 0 and end >= start:
                return list(ET.fromstring(raw[start:end + len('</hierarchy>')]).iter('node'))
        except (ET.ParseError, subprocess.TimeoutExpired, subprocess.CalledProcessError):
            pass
        return []

    def find(self, pattern, *, enabled=False, package=None):
        for node in self.nodes():
            if enabled and node.get('enabled') != 'true':
                continue
            if package and node.get('package') != package:
                continue
            fields = (node.get('text', ''), node.get('content-desc', ''), node.get('resource-id', ''))
            if any(re.search(pattern, field, re.I) for field in fields):
                return node.attrib
        return None

    def expect(self, pattern, timeout=45, **filters):
        return wait_for(lambda: self.find(pattern, **filters), pattern, timeout)

    @staticmethod
    def center(node):
        left, top, right, bottom = map(int, re.fullmatch(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]', node['bounds']).groups())
        return (left + right) // 2, (top + bottom) // 2

    def tap(self, pattern, **filters):
        node = self.expect(pattern, enabled=True, **filters)
        self.shell('input', 'tap', *self.center(node))

    def enter(self, text):
        self.shell('input', 'text', text.replace(' ', '%s'))

    def key(self, key):
        self.shell('input', 'keyevent', key)

    def hide_keyboard(self):
        if 'mInputShown=true' in self.shell('dumpsys', 'input_method'):
            self.key('BACK')

    def shot(self, path):
        data = self.run('exec-out', 'screencap', '-p', binary=True)
        if not data.startswith(b'\x89PNG\r\n\x1a\n') or not data.endswith(b'IEND\xaeB`\x82'):
            raise RuntimeError('adb returned an incomplete screenshot')
        path.write_bytes(data)
