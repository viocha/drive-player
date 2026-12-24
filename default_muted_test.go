package main

import (
	"os"
	"testing"
)

func TestDefaultMutedSettingPersistsAndRollsBack(t *testing.T) {
	t.Setenv("APPDATA", t.TempDir())
	service, err := NewAppService()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.close() })
	if service.GetState().DefaultMuted {
		t.Fatal("默认不应静音播放")
	}
	// 旧版本配置没有该字段，升级后也使用默认值。
	if err := os.WriteFile(service.configPath, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	legacy, err := NewAppService()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = legacy.close() })
	if legacy.GetState().DefaultMuted {
		t.Fatal("旧配置应保留非静音播放行为")
	}
	if state, err := legacy.SetDefaultMuted(true); err != nil || !state.DefaultMuted {
		t.Fatalf("保存开启默认静音失败：%v", err)
	}
	restarted, err := NewAppService()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = restarted.close() })
	if !restarted.GetState().DefaultMuted {
		t.Fatal("重启后应保留开启默认静音的设置")
	}
	restarted.configPath = t.TempDir()
	if _, err := restarted.SetDefaultMuted(false); err == nil || !restarted.GetState().DefaultMuted {
		t.Fatal("保存失败时应保留已保存的设置")
	}
}
