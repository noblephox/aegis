package main

import (
	"os"

	"github.com/noblephox/aegis/internal/cli"
)

var version = "2.0.0-dev"

func main() {
	os.Exit(cli.Main(version))
}
