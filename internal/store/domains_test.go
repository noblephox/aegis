package store

import (
	"context"
	"path/filepath"
	"testing"
)

// An older Aegis goes on with a database that a newer one has used, and the
// newer one with what the older one did.
func TestDomainSettingsAndOlderVersions(t *testing.T) {
	path, ctx := filepath.Join(t.TempDir(), "aegis.db"), context.Background()
	var st *Store
	open := func() {
		t.Helper()
		var err error
		if st != nil {
			_ = st.Close()
		}
		if st, err = Open(path); err != nil {
			t.Fatal(err)
		}
	}
	domain := func(name string) Domain {
		t.Helper()
		all, err := st.ListDomains(ctx)
		if err != nil {
			t.Fatal(err)
		}
		for _, d := range all {
			if d.Name == name {
				return d
			}
		}
		t.Fatal("no", name)
		return Domain{}
	}
	open()
	defer func() { _ = st.Close() }()
	old := func(q string, args ...any) {
		t.Helper()
		if _, err := st.pool.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	// As 2.3 writes it.
	const save = `INSERT INTO domains(name, dns, token, zone_id, created_at) VALUES(?, ?, ?, ?, ?)
		ON CONFLICT(name) DO UPDATE SET dns = excluded.dns, token = excluded.token, zone_id = excluded.zone_id`
	old(save, "example.org", "cloudflare", "t", "z", "")
	if d := domain("example.org"); !d.AutoDNS || d.Certificates != CertificatesPort80 {
		t.Fatalf("%+v", d)
	}
	if err := st.SaveDomain(ctx, Domain{Name: "example.org", DNS: DNSCloudflare, Certificates: CertificatesCloudflare, Token: "t", ZoneID: "z"}); err != nil {
		t.Fatal(err)
	}
	open()
	open()
	if d := domain("example.org"); d.AutoDNS || d.Certificates != CertificatesCloudflare {
		t.Fatalf("%+v", d)
	}
	old(save, "example.org", "manual", "", "", "")
	if d := domain("example.org"); !d.AutoDNS || d.Certificates != CertificatesPort80 {
		t.Fatalf("%+v", d)
	}

	if a, err := st.GetAddresses(ctx); err != nil || a.IPv4.Mode != AddressAuto || a.IPv6.Mode != AddressAuto {
		t.Fatal(a, err)
	}
	want := AddressSettings{AddressSetting{AddressSet, "1.2.3.4"}, AddressSetting{Mode: AddressOff}}
	if err := st.SetAddresses(ctx, want); err != nil {
		t.Fatal(err)
	}
	if a, err := st.GetAddresses(ctx); err != nil || a != want {
		t.Fatal(a, err)
	}
}
