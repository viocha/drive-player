package main

import (
	"os"
	"testing"
)

func TestFileSortPersistsAndRollsBack(t *testing.T) {
	t.Setenv("APPDATA", t.TempDir())
	service, err := NewAppService()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.close() })
	state := service.GetState()
	if state.FileSort != "name-asc" {
		t.Fatal("默认应按名称升序")
	}
	if err := os.WriteFile(service.configPath, []byte(`{"fileSort":"invalid"}`), 0600); err != nil {
		t.Fatal(err)
	}
	legacy, err := NewAppService()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = legacy.close() })
	state = legacy.GetState()
	if state.FileSort != "name-asc" {
		t.Fatal("无效配置应恢复默认值")
	}
	for _, by := range []string{"name", "size", "modifiedAt"} {
		for _, order := range []string{"asc", "desc"} {
			state, err = legacy.SetFileSort(by + "-" + order)
			if err != nil || state.FileSort != by+"-"+order {
				t.Fatalf("保存排序失败：%v", err)
			}
		}
	}
	if _, err := legacy.SetFileSort("unknown-asc"); err == nil {
		t.Fatal("应拒绝无效排序字段")
	}
	if _, err := legacy.SetFileSort("name-unknown"); err == nil {
		t.Fatal("应拒绝无效排序顺序")
	}
	restarted, err := NewAppService()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = restarted.close() })
	state = restarted.GetState()
	if state.FileSort != "modifiedAt-desc" {
		t.Fatal("重启后应保留排序配置")
	}
	restarted.configPath = t.TempDir()
	if _, err := restarted.SetFileSort("name-asc"); err == nil {
		t.Fatal("应报告保存失败")
	}
	state = restarted.GetState()
	if state.FileSort != "modifiedAt-desc" {
		t.Fatal("保存失败应保留原配置")
	}
}
