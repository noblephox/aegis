// Package aegis holds the files the CLI needs to install the optional modules.
package aegis

import _ "embed"

//go:embed frontend/deploy/docker-compose.yml
var PanelCompose []byte

//go:embed portal/deploy/docker-compose.yml
var PortalCompose []byte
