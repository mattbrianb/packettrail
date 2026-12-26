//go:build !windows && !darwin && !linux

package web

import "net/http"

func (s *Server) registerProcessActions(_ *http.ServeMux) {}
