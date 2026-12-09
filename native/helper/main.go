package main

import (
	"bufio"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"strconv"
	"strings"
)

const (
	// maxLineBytes is the largest accepted stdin line. Window titles can be
	// long; the protocol requires a scanner buffer of at least 1 MiB.
	maxLineBytes = 4 << 20
)

func main() {
	opts, warnings, err := parseArgs(os.Args[1:], os.Getenv("TOPMOST_APP_PID"), os.Getpid())
	logger := newLogger(os.Stderr, opts.logLevel == "debug")
	for _, warning := range warnings {
		logger.Errorf("%s", warning)
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "topmost-helper: %v\n", err)
		fmt.Fprintf(os.Stderr, "usage: topmost-helper [--exclude-pid=<pid>]... [--exclude-title=<text>]... [--log-level=error|debug]\n")
		os.Exit(2)
	}

	backend := newBackend(backendOptions{
		ExcludePIDs:   opts.excludePIDs,
		ExcludeTitles: opts.excludeTitles,
	})
	defer backend.Close()

	srv := newServer(backend, bufio.NewWriterSize(os.Stdout, 64*1024), logger)
	if err := srv.serve(os.Stdin); err != nil {
		logger.Errorf("fatal: %v", err)
		os.Exit(1)
	}
}

// cliOptions is the parsed command line.
type cliOptions struct {
	excludePIDs   []int
	excludeTitles []string
	logLevel      string
}

// stringList is a repeatable string flag (--exclude-pid / --exclude-title).
type stringList []string

func (l *stringList) String() string { return strings.Join(*l, ",") }

func (l *stringList) Set(value string) error {
	*l = append(*l, value)
	return nil
}

// parseArgs parses the helper command line and merges TOPMOST_APP_PID and the
// helper's own pid into the exclusion list. It returns non-fatal warnings
// separately so they can be logged after --log-level is known.
func parseArgs(args []string, envPID string, ownPID int) (cliOptions, []string, error) {
	var (
		opts     cliOptions
		pids     stringList
		titles   stringList
		warnings []string
	)

	fs := flag.NewFlagSet("topmost-helper", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.Var(&pids, "exclude-pid", "process id whose windows are hidden (repeatable)")
	fs.Var(&titles, "exclude-title", "hide windows whose title contains this text (repeatable)")
	fs.StringVar(&opts.logLevel, "log-level", "error", "log level: error or debug")

	if err := fs.Parse(args); err != nil {
		return opts, warnings, err
	}
	if fs.NArg() > 0 {
		return opts, warnings, fmt.Errorf("unexpected arguments: %s", strings.Join(fs.Args(), " "))
	}
	switch opts.logLevel {
	case "error", "debug":
	default:
		return opts, warnings, fmt.Errorf("invalid --log-level %q (want \"error\" or \"debug\")", opts.logLevel)
	}

	seen := make(map[int]struct{}, len(pids)+2)
	addPID := func(raw string) error {
		pid, err := strconv.Atoi(strings.TrimSpace(raw))
		if err != nil || pid <= 0 {
			return fmt.Errorf("invalid pid %q", raw)
		}
		if _, ok := seen[pid]; ok {
			return nil
		}
		seen[pid] = struct{}{}
		opts.excludePIDs = append(opts.excludePIDs, pid)
		return nil
	}

	for _, raw := range pids {
		if err := addPID(raw); err != nil {
			return opts, warnings, err
		}
	}
	// The helper itself never exposes windows, but excluding its own pid is
	// cheap protection against console/host windows on unusual setups.
	if err := addPID(strconv.Itoa(ownPID)); err != nil {
		return opts, warnings, err
	}
	if env := strings.TrimSpace(envPID); env != "" {
		if err := addPID(env); err != nil {
			warnings = append(warnings, fmt.Sprintf("ignoring TOPMOST_APP_PID: %v", err))
		}
	}

	for _, title := range titles {
		if title = strings.TrimSpace(title); title != "" {
			opts.excludeTitles = append(opts.excludeTitles, title)
		}
	}
	return opts, warnings, nil
}

// logger writes to stderr only. stdout is reserved for protocol JSON.
type logger struct {
	l     *log.Logger
	debug bool
}

func newLogger(w io.Writer, debug bool) *logger {
	return &logger{l: log.New(w, "", log.LstdFlags), debug: debug}
}

func (l *logger) Debugf(format string, args ...any) {
	if l.debug {
		l.l.Printf("[debug] "+format, args...)
	}
}

func (l *logger) Errorf(format string, args ...any) {
	l.l.Printf("[error] "+format, args...)
}
