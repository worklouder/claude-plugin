# Changelog

All notable changes to this plugin. Versions follow [Semantic Versioning](https://semver.org/).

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
