package main

import (
	"mime"
	"testing"
)

func TestFileContentTypePrefersWebDAVAndInfersMissing(t *testing.T) {
	const success = "HTTP/1.1 200 OK"
	for _, tc := range []struct {
		name      string
		upstream  string
		secondary string
		directory bool
		want      string
	}{
		{name: "movie.mp4", upstream: "application/octet-stream", want: "application/octet-stream"},
		{name: "movie.mp4", upstream: "video/custom", want: "video/custom"},
		{name: "movie.mp4", secondary: "video/other", want: "video/other"},
		{name: "movie.MP4", upstream: " ", want: "video/mp4"},
		{name: "movie.webm", want: "video/webm"},
		{name: "movie.unknown-drive-player-test", want: "application/octet-stream"},
		{name: "movie", want: "application/octet-stream"},
		{name: "folder.mp4", directory: true, want: ""},
	} {
		t.Run(tc.name+"/"+tc.upstream+"/"+tc.secondary, func(t *testing.T) {
			prop := davProp{DisplayName: tc.name, ContentType: tc.upstream}
			if tc.directory {
				prop.ResourceType.Collection = &struct{}{}
			}
			item := davResponse{Href: "/dav/" + tc.name, PropStats: []davPropStat{{Status: success, Prop: prop}}}
			if tc.secondary != "" {
				item.PropStats = append(item.PropStats, davPropStat{Status: success, Prop: davProp{ContentType: tc.secondary}})
			}
			entry, ok := davResponseToEntry(item, "https://example.invalid/dav")
			if !ok || entry.ContentType != tc.want {
				t.Fatalf("ContentType = %q, want %q (ok=%v)", entry.ContentType, tc.want, ok)
			}
		})
	}
}

func TestInferFileContentTypeVideoFallback(t *testing.T) {
	for extension, fallback := range map[string]string{
		".m4v": "video/x-m4v", ".mov": "video/quicktime", ".mkv": "video/x-matroska",
		".avi": "video/x-msvideo", ".wmv": "video/x-ms-wmv", ".flv": "video/x-flv",
		".ts": "video/mp2t", ".m2ts": "video/mp2t",
	} {
		want := mime.TypeByExtension(extension)
		if want == "" {
			want = fallback
		}
		if got := inferFileContentType("movie" + extension); got != want {
			t.Errorf("%s: got %q, want %q", extension, got, want)
		}
	}
}
