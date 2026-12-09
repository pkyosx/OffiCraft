package main

import (
	"io/fs"
	"syscall"
	"time"
)

func dupOnto(oldfd, newfd int) error { return syscall.Dup2(oldfd, newfd) }

func fileBirthTime(info fs.FileInfo) (time.Time, bool) {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return time.Time{}, false
	}
	return time.Unix(st.Birthtimespec.Sec, st.Birthtimespec.Nsec), true
}
