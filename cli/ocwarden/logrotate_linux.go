package main

import (
	"io/fs"
	"syscall"
	"time"
)

// linux/arm64 has no dup2 system call.
func dupOnto(oldfd, newfd int) error { return syscall.Dup3(oldfd, newfd, 0) }

// stat(2) carries no creation time on Linux.
func fileBirthTime(fs.FileInfo) (time.Time, bool) { return time.Time{}, false }
