//go:build !windows

package web

import "net/http"

func (s *Server) registerProcessActions(_ *http.ServeMux) {}
