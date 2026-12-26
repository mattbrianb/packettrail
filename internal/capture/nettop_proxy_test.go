package capture

import (
	"maps"
	"testing"
)

const proxiedSample = `,bytes_in,bytes_out,
Google Chrome H.500,0,0,
tcp4 192.0.2.10:50001<->198.51.100.1:443,0,0,
tcp4 192.0.2.10:50002<->198.51.100.2:443,0,0,
tcp4 192.0.2.10:50003<->198.51.100.3:443,900,100,
Safari.600,0,0,
tcp4 192.0.2.10:50010<->198.51.100.2:443,0,0,
Google Chrome H.501,0,0,
tcp4 192.0.2.10:50020<->198.51.100.1:443,0,0,
com.example.fil.700,9000,900,
tcp4 192.0.2.10:60001<->198.51.100.1:443,5000,500,
tcp4 192.0.2.10:60002<->198.51.100.2:443,3000,300,
tcp4 192.0.2.10:60003<->198.51.100.3:443,1000,100,
tcp4 192.0.2.10:60004<->198.51.100.4:443,1000,100,
curl.800,10,10,
tcp4 192.0.2.10:50030<->198.51.100.1:443,10,10,
`

func TestProxyOwners(t *testing.T) {
	rows := ParseNettop([]byte(proxiedSample))
	got := map[string]int{}
	for i, j := range proxyOwners(rows, func(r NettopRow) string { return r.Name }, func(r NettopRow) bool { return r.PID == 700 }) {
		got[rows[i].Local.String()] = rows[j].PID
	}
	// .1 belongs to Chrome alone (two of its processes). .2 is open in two apps,
	// Chrome's own socket to .3 counts its bytes itself, and nobody has .4 open.
	if want := map[string]int{"192.0.2.10:60001": 500}; !maps.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	if n := len(proxyOwners(rows, func(r NettopRow) string { return r.Name }, func(NettopRow) bool { return false })); n != 0 {
		t.Errorf("%d rows credited without a network extension", n)
	}
}
