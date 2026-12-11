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

    def identity(self):
        self.d.shell('am', 'start', '-W', '-n', APP + '/.MainActivity')
        self.d.expect(r'^Your market identity$', timeout=100)
        self.did = self.d.expect(r'^did:key:z[1-9A-HJ-NP-Za-km-z]+$')['text']
        return 'Fresh install shows the device DID and its Solana address.'

    def authorize(self):
        self.d.tap('^Continue$')
        self.d.tap('^Connect wallet$')
        self.d.expect('^Authorize dapp$', package=WALLET)
        self.d.expect('Bond Markets', package=WALLET)
        return 'Fake Wallet identifies Bond Markets and asks to authorize the account.'

    def binding_prompt(self):
        self.d.tap('^Authorize$', package=WALLET)
        self.d.expect(r'^Sign message\(s\)$', package=WALLET)
        return 'A separate wallet approval requests the device binding message.'

    def bound(self):
        self.d.tap('^Authorize$', package=WALLET)
        self.d.expect('^Wallet bound to your identity$', package=APP)
        self.address = self.d.expect(r'^[1-9A-HJ-NP-Za-km-z]{32,44}$', package=APP)['text']
        return 'The APK verified the binding signature and shows the linked wallet.'

    def enter_pin(self, button):
        # Read each shuffled layout once. Its positions stay fixed until submit.
        self.d.expect('^Digit [0-9]$')
        digits = {n.get('content-desc'): n.attrib for n in self.d.nodes()}
        for digit in self.pin:
            self.d.shell('input', 'tap', *self.d.center(digits['Digit ' + digit]))
        self.d.tap(button)

    def onboarding(self):
        self.d.tap('^Continue$')
        self.d.tap('^PIN$')
        self.d.tap('^Continue$')
        self.d.expect('^Choose a PIN$')
        self.enter_pin('^Next$')
        self.d.expect('^Confirm your PIN$')
        self.enter_pin('^Save PIN$')
        self.d.tap('^Watch JUP$')
        self.d.expect('1 on your watchlist')
        self.d.tap('^Open market chat$')
        self.d.expect('^Market chat$')
        self.d.expect(r'Mention Scout|@scout')
        return 'Onboarding enrolled a PIN, saved JUP to the watchlist and opened Market chat with Scout.'

    def token(self):
        self.d.tap('^Message,')
        self.d.enter(JUP)
        self.d.tap('^Send token card$')
        self.d.hide_keyboard()
        self.d.expect(r'Posted price \$0\.19')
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
        self.enter_pin('^Unlock$')
        self.d.expect(r'^Sign transaction\(s\)$', package=WALLET)
        return 'The JUP up call for 24h reached Fake Wallet through Mobile Wallet Adapter.'

    def call_signed(self):
        self.d.tap('^Authorize$', package=WALLET)
        self.d.expect('devnet', package=WALLET)
        self.d.tap('^Simulate submitted$', package=WALLET)
        self.d.expect('^Call pending$')
        proof = self.state / 'signed-call.json'
        wait_for(proof.is_file, 'independent Ed25519 verification of the posted memo')
        call = json.loads(proof.read_text())['call']
        expected = {'caller': self.address, 'did': self.did, 'token': JUP, 'direction': 'up', 'horizon': '24h'}
        if any(call[key] != value for key, value in expected.items()):
            raise RuntimeError('The signed memo does not match the device, wallet or call')
        shutil.copyfile(proof, self.out / proof.name)
        return 'The bound wallet signed the memo. Fake Wallet simulated submission. The app shows Call pending.'

    def alert_rule(self):
        # The command opens the same alert sheet as the token card with the threshold filled in.
        self.d.tap('^Message,')
        self.d.enter('/alert $JUP above ' + THRESHOLD)
        self.d.tap('^Review price alert$')
        self.d.tap('^Create alert$')
        self.d.tap('^Allow$')
        self.d.expect(r'Alert set\.')
        return f'The room has a JUP price-above rule at USD {THRESHOLD} and Android notification permission.'

    def notification(self):
        self.d.key('HOME')
        self.server.stdin.write('cross\n')
        self.server.stdin.flush()
        wait_for((self.state / 'fired.json').is_file, 'the server to publish the alert receipt')
        # Expedite the registered Android worker rather than post a shell notification.
        def worker():
            jobs = self.d.shell('dumpsys', 'jobscheduler', APP)
            return re.search(r'JOB #[^\s/]+/(\d+):[^\n]+ ' + re.escape(APP) + r'/androidx.work.impl.background.systemjob.SystemJobService', jobs)
        job = wait_for(worker, 'the app WorkManager job')
        self.d.shell('cmd', 'jobscheduler', 'run', '-f', APP, job[1])
        self.d.shell('cmd', 'statusbar', 'expand-notifications')
        self.d.expect('^Price alert$', timeout=90)
        self.d.expect('JUPyiw')
        return 'The server crossed the recorded price threshold while the app was backgrounded. Android delivered the app notification.'

    def open_alert(self):
        self.d.tap('^Price alert$')
        self.unlock_if_needed()
        self.d.expect('^Jupiter$|^JUP$')
        self.d.expect('Powered by Coingecko API')
        return 'Tapping the notification opened JUP in the installed APK.'

    def unlock_if_needed(self):
        if self.d.find('^Digit [0-9]$'):
            self.enter_pin('^Confirm$|^Unlock$')

    def widget(self):
        self.d.key('HOME')
        width, height = map(int, re.findall(r'(\d+)x(\d+)', self.d.shell('wm', 'size'))[-1])
        x, y = width // 2, int(height * 0.45)
        self.d.shell('input', 'swipe', x, y, x, y, 1100)
        self.d.tap('^Widgets$')
        self.d.tap('widgets_search_bar_edit_text$')
        self.d.enter('Bond Markets')
        self.d.hide_keyboard()
        self.d.tap('^Bond Markets$')
        node = self.d.expect('^Bond Markets watchlist$')
        self.d.shell('input', 'tap', *self.d.center(node))
        self.d.tap(r'^Add(?: to home screen)?$')
        self.d.expect(r'JUP, \$0\.19[^,]*, 24 hour change', timeout=90)
        return 'The Pixel launcher hosts the watchlist widget with the recorded JUP price and signed 24h change.'

    def no_crash(self):
        log = self.d.run('logcat', '-b', 'crash', '-d')
        if re.search(r'(?:Process: |>>> )' + re.escape(APP) + r'\b', log):
            raise RuntimeError('The crash buffer contains a Bond Markets crash')
        if not self.d.shell('pidof', APP):
            raise RuntimeError('The app process is no longer running')
        return 'The app process is alive with no Bond Markets exception in the Android crash buffer.'
