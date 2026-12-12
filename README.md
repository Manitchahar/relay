<p align="center">
  <img src="logo.svg" width="112" alt="Relay logo">
</p>

<h1 align="center">Relay</h1>

<p align="center">A terminal workspace for local coding agents.</p>

Relay lets you use Codex, Claude and Copilot from one terminal chat. Press Tab
to switch agents mid-conversation, for example when one hits its usage limit, and
the same thread continues with its context handed over. It runs on a local
[T3 Code](https://github.com/pingdotgg/t3code) server: it connects to a running
T3 Code, or starts its own.

The code lives in [apps/terminal](apps/terminal/README.md). That README covers
setup, keys, the offline demo and development.

[Watch the launch film](https://github.com/Manitchahar/relay/releases/tag/relay-launch-media-v2) (46 seconds, scripted demo).

## Try it

Requires Node 24.15 or newer. The T3 Code desktop app is not needed: the first
live start downloads T3's command-line runtime once (about 160 MB). You also need
Git, and Codex, Claude Code or Copilot CLI installed and signed in for live mode.

```sh
git clone --branch relay-terminal https://github.com/Manitchahar/relay.git
cd relay/apps/terminal
npm ci
npm run bootstrap
npm run build
node dist/relay.mjs --demo     # offline, spends nothing
npm install -g ./dist
```

Then run `relay` in any project folder.

Keys: Tab switches agent, Ctrl+B lists chats, `?` shows help, Ctrl+Q quits.

## Docs

- [Delivery plan and status](PLAN.md)
- [T3 Code parity notes](T3-PARITY.md)
- [Research notes](docs/research)
