# Changelog

All notable changes to this plugin. Versions follow [Semantic Versioning](https://semver.org/).

## [1.5.0] - 2026-12-15

### Features

- **sessions:** reattach a detached tmux session in a new terminal window (#16)
- **helper:** replace a helper left running from an older plugin version

### Fixes

- **sessions:** light the parent session's key while its subagents run, and turn it amber when one waits on a permission prompt (#7)

### Contributors

- Thanks to @th0mi for lighting a session's key while its subagents run (#7).

## [1.4.0] - 2026-12-14

### Features

- **linux:** download the Linux Node.js build, use the XDG data folder and open setup with xdg-open
- **linux:** find sessions through /proc and raise their terminal window
- **linux:** select tabs and open New Chat in kitty, WezTerm, Konsole and Ghostty
- **linux:** select tmux panes and open New Chat in tmux
- **sessions:** reach each app through a driver, and add kitty and WezTerm on macOS
- **sessions:** select tmux panes on macOS and Linux

### Fixes

- **linux:** mention Linux in metadata and lights-only messages
- **sessions:** raise the window when a tab can't be selected, and clearer errors

### Contributors

- Thanks to @BeekrBonkr for Linux support and tmux, kitty, WezTerm, Konsole and Ghostty (#11, #12, #13).

## [1.3.0] - 2026-12-03

### Breaking changes

- **setup:** install a separate layer for Claude Desktop. The Claude Code layer is now named Claude-CLI, and setup is offered again so each layer is tracked on its own.

### Features

- **sessions:** support Claude Desktop sessions
- **helper:** let users choose the helper port
- **skills:** add /worklouder:port

### Fixes

- **sessions:** let a new conversation take over a Claude Desktop session's key after /clear
- **sessions:** keep desktop keys when Claude Desktop's session folders can't be found
- **helper:** stop helpers that predate the stop command
- **helper:** make port changes safe with several sessions running

### Performance

- **hook:** get the first-run setup URL in the helper's event reply

## [1.2.0] - 2026-12-01

### Features

- **setup:** show device name instead of serial number

### Fixes

- **sessions:** ignore background sessions

## [1.1.0] - 2026-11-25

### Features

- **layer:** turn off layer lighting and use orange group color

## [1.0.0] - 2026-11-13

Initial public release.
