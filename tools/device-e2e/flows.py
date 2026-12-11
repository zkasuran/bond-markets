"""UI checks for the installed APK. Each successful step ends on the screen it proves."""
import json
import re
import secrets
import shutil

from device import wait_for

APP = 'com.zkasuran.bondmarkets'
WALLET = 'com.solana.mobilewalletadapter.fakewallet'
JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
THRESHOLD = '0.19151507483'


class Flows:
    def __init__(self, device, server, state, out):
        self.d = device
        self.server = server
        self.state = state
        self.out = out
        self.pin = ''.join(secrets.choice('0123456789') for _ in range(4))
        self.binding_retried = False

    def identity(self):
        self.d.shell('am', 'start', '-W', '-n', APP + '/.MainActivity')
        self.d.expect(r'^Your market identity$', timeout=100)
        self.did = self.d.expect(r'^did:key:z[1-9A-HJ-NP-Za-km-z]+$')['text']
        return 'Fresh install shows the device DID and its Solana address.'

    def authorize(self):
        self.d.tap('^Continue$')
        # The empty AVD has no enrolled biometric. Set the app PIN before the first signature.
        self.d.tap('^Skip wallet$')
        self.d.tap('^PIN$')
        self.d.tap('^Continue$')
        self.d.expect('^Choose a PIN$')
        self.enter_pin('^Next$')
        self.d.expect('^Confirm your PIN$')
        self.enter_pin('^Save PIN$')
        self.d.expect('^Pick tokens to watch$')
        self.d.tap('^Back$', package=APP)
        self.d.expect('^Protect the app$')
        self.d.tap('^Back$', package=APP)
        self.d.tap('^Connect wallet$')
        self.expect_after_pin('^Authorize dapp$', package=WALLET)
        self.d.expect('Bond Markets', package=WALLET)
        return 'Fake Wallet identifies Bond Markets and asks to authorize the account.'

    def binding_prompt(self):
        self.d.tap('^Authorize$', package=WALLET)
        self.wait_for_binding(r'^Sign message\(s\)$', WALLET)
        return 'A separate wallet approval requests the device binding message.'

    def bound(self):
        self.d.tap('^Authorize$', package=WALLET)
        self.wait_for_binding('^Wallet bound to your identity$', APP)
        self.address = self.d.expect(r'^[1-9A-HJ-NP-Za-km-z]{32,44}$', package=APP)['text']
        retry = ' Used the Sign wallet binding retry once.' if self.binding_retried else ''
        return 'The APK verified the binding signature and shows the linked wallet.' + retry

    def wait_for_binding(self, pattern, package):
        # Allow the native MWA client's 90 second deadline before acting on a stalled wallet.
        result = pattern + r'|Wallet binding did not finish\.'
        try:
            screen = self.expect_after_pin(result, timeout=120)
        except RuntimeError:
            if not self.d.find('Session active, awaiting requests', package=WALLET):
                raise
            self.d.key('BACK')
            screen = self.expect_after_pin(result)
        if screen['package'] == package and any(re.search(pattern, screen[field], re.I) for field in ('text', 'content-desc')):
            return
        if self.binding_retried:
            raise RuntimeError('The wallet binding failed again after retry')
        self.binding_retried = True
        self.d.tap('^Sign wallet binding$', package=APP)
        self.expect_after_pin(r'^Sign message\(s\)$', package=WALLET, timeout=120)
        if package == APP:
            self.d.tap('^Authorize$', package=WALLET)
            self.expect_after_pin(pattern, package=APP, timeout=120)

    def enter_pin(self, button):
        # Read each shuffled layout once. Its positions stay fixed until submit.
        self.d.expect('^Digit [0-9]$')
        digits = {n.get('content-desc'): n.attrib for n in self.d.nodes()}
        for digit in self.pin:
            self.d.shell('input', 'tap', *self.d.center(digits['Digit ' + digit]))
        self.d.tap(button)

    def expect_after_pin(self, pattern, *, package=None, timeout=45):
        # Protection may still be inside its grace window. Wait for either outcome.
        node = self.d.expect(pattern + r'|^Digit [0-9]$', timeout=timeout)
        if node['package'] == APP and re.fullmatch(r'Digit [0-9]', node.get('content-desc', '')):
            self.enter_pin('^Unlock$')
        elif package is None or node['package'] == package:
            return node
        return self.d.expect(pattern, package=package, timeout=timeout)

    def onboarding(self):
        self.d.tap('^Continue$')
        self.d.expect('^Protect the app$')
        self.d.tap('^Continue$')
        self.d.tap('^Watch JUP$')
        self.d.expect('1 on your watchlist')
        self.d.tap('^Open market chat$')
        self.d.expect('^Market chat$')
        self.d.expect(r'Mention Scout|@scout')
        return 'Onboarding enrolled a PIN, saved JUP to the watchlist and opened Market chat with Scout.'

    def token(self):
        self.d.tap('^Room message$|^Message,')
        self.d.enter(JUP)
        self.d.tap('^Send token card$')
        self.expect_after_pin(r'Posted price \$0\.19', package=APP)
        self.d.expect('Since posted')
        return 'The signed room card shows the JUP snapshot, its posted price and the change since posting.'

    def safety(self):
        self.d.tap('^Check token safety$')
        self.d.expect('^CAUTION$')
        self.d.expect(r'64\.7052%')
        return 'The JUP safety check reports caution. The ten largest wallets hold 64.7052% in the recording.'

    def call_prompt(self):
        self.d.key('BACK')
        self.d.tap('^Call it$')
        self.d.tap('^Up$')
        self.d.tap('^24h$')
        self.d.expect(r'Solana Devnet')
        self.d.tap('^Sign and post call$')
        self.expect_after_pin(r'^Sign transaction\(s\)$', package=WALLET)
        return 'The JUP up call for 24h reached Fake Wallet through Mobile Wallet Adapter.'

    def call_signed(self):
        self.d.tap('^Authorize$', package=WALLET)
        self.d.expect('devnet', package=WALLET)
        self.d.tap('^Simulate submitted$', package=WALLET)
        self.d.expect(r'^Call pending$|^Digit \d$')
        self.unlock_if_needed()
        self.d.expect('^Call pending$')
        proof = self.state / 'signed-call.json'
        wait_for(proof.is_file, 'independent Ed25519 verification of the posted memo')
        evidence = json.loads(proof.read_text())
        call = evidence['call']
        expected = {'caller': self.address, 'did': self.did, 'token': JUP, 'direction': 'up', 'horizon': '24h'}
        if any(call[key] != value for key, value in expected.items()):
            raise RuntimeError('The signed memo does not match the device, wallet or call')
        shutil.copyfile(proof, self.out / proof.name)
        if evidence.get('devnet') is not None:
            check = evidence['devnet']
            if not check['valid']:
                raise RuntimeError('The blockhash expired before verification of the wallet signature')
            return (f'The bound wallet signed the memo. Devnet confirmed its blockhash was valid at slot '
                    f'{check["checkedAtSlot"]}. Fake Wallet simulated submission. The receipt remains pending.')
        return 'The bound wallet signed the memo. Fake Wallet simulated submission. The app shows Call pending.'

    def alert_rule(self):
        self.d.shell('am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', 'bondmarkets://token/' + JUP, APP)
        def alert_form():
            if self.d.find(r'^0\.25$'):
                return True
            self.unlock_if_needed()
            button = self.d.find('set-price-alert$', enabled=True)
            if button:
                self.d.shell('input', 'tap', *self.d.center(button))
            return False

        wait_for(alert_form, 'the token alert form')
        self.d.tap(r'^0\.25$')
        self.d.enter(THRESHOLD)
        self.d.expect('^' + re.escape(THRESHOLD) + '$')
        self.d.hide_keyboard()
        self.d.tap('create-price-alert$')
        self.d.tap('^Allow$')
        self.d.expect(r'Alert set\.|^Digit \d$')
        self.unlock_if_needed()
        self.d.expect(r'Price above \$' + re.escape(THRESHOLD))
        return f'The room has a JUP price-above rule at USD {THRESHOLD} and Android notification permission.'

    def notification(self):
        self.d.key('HOME')
        self.server.stdin.write('cross\n')
        self.server.stdin.flush()
        wait_for((self.state / 'fired.json').is_file, 'the server to publish the alert receipt')
        # Expedite the registered Android worker rather than post a shell notification.
        def worker():
            jobs = self.d.shell('dumpsys', 'jobscheduler', APP)
            return re.search(r'JOB (?:(?P<namespace>[\w.]+):|#)[^\s/]+/(?P<id>\d+):\s+\S+\s+'
                             r'(?:@[^@\s]+@)?' + re.escape(APP) + r'/androidx\.work\.impl\.background\.systemjob\.SystemJobService', jobs)
        job = wait_for(worker, 'the app WorkManager job')
        namespace = ['-n', job['namespace']] if job['namespace'] else []
        self.d.shell('cmd', 'jobscheduler', 'run', '-f', *namespace, APP, job['id'])
        self.d.shell('cmd', 'statusbar', 'expand-notifications')
        self.d.expect('^Price alert$', timeout=90)
        self.d.expect('JUPyiw')
        return 'The server crossed the recorded price threshold while the app was backgrounded. Android delivered the app notification.'

    def open_alert(self):
        self.d.tap('^Price alert$')
        self.d.expect(r'^Token overview$|^Digit \d$')
        self.unlock_if_needed()
        self.d.expect('^Token overview$')
        self.d.expect('^(?:Mint address: )?' + JUP + '$')
        self.d.expect('Powered by Coingecko API')
        return 'Tapping the notification opened JUP in the installed APK.'

    def unlock_if_needed(self):
        if self.d.find('^Digit [0-9]$'):
            self.enter_pin('^Confirm$|^Unlock$')
            def unlocked():
                nodes = self.d.nodes()
                return nodes and not any(n.get('text') == 'Bond is locked' or
                                         n.get('content-desc', '').startswith('Digit ') for n in nodes)
            wait_for(unlocked, 'the app lock overlay to close')

    def widget(self):
        self.d.key('HOME')
        self.d.expect('^At a glance$')
        width, height = map(int, re.findall(r'(\d+)x(\d+)', self.d.shell('wm', 'size'))[-1])
        x, y = width // 2, int(height * 0.45)
        def picker_menu():
            if self.d.find('^Widgets$'):
                return True
            self.d.shell('input', 'swipe', x, y, x, y, 1100)
            return False
        wait_for(picker_menu, 'the home screen widgets menu')
        self.d.tap('^Widgets$')
        self.d.tap('widgets_search_bar_edit_text$')
        self.d.enter('Bond Markets')
        self.d.hide_keyboard()
        self.d.tap('^Bond Markets$')
        node = self.d.expect('^Bond Markets watchlist$')
        self.d.shell('input', 'tap', *self.d.center(node))
        self.d.tap(r'^Add(?: to home screen)?$')
        price_row = r'^JUP, \$0\.19, 24 hour change -4\.67%'
        self.d.expect(price_row, timeout=90)
        self.d.key('BACK')  # Finish the launcher's widget resize mode.
        self.d.expect(price_row)
        self.d.expect('^Bond Markets watchlist$', package='com.google.android.apps.nexuslauncher')
        return 'The Pixel home screen shows JUP at $0.19 with a 24h change of -4.67%.'

    def no_crash(self):
        log = self.d.run('logcat', '-b', 'crash', '-d')
        if re.search(r'(?:Process: |>>> )' + re.escape(APP) + r'\b', log):
            raise RuntimeError('The crash buffer contains a Bond Markets crash')
        exits = self.d.shell('dumpsys', 'activity', 'exit-info', APP)
        if re.search(r'reason=\d+ \((CRASH|CRASH_NATIVE|ANR)\)', exits):
            raise RuntimeError('Android recorded a crash or ANR for Bond Markets')
        if not self.d.shell('pidof', APP):
            raise RuntimeError('The app process is no longer running')
        return 'The app process is alive with no Bond Markets exception in the Android crash buffer.'
