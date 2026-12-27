package main

import (
	"os"
	"testing"
)

func TestShowRemainingTimeSettingPersistsAndRollsBack(t *testing.T) {
	t.Setenv("APPDATA", t.TempDir())
	service, err := NewAppService()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.close() })
	if service.GetState().ShowRemainingTime {
		t.Fatal("默认应显示总时长")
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
	if legacy.GetState().ShowRemainingTime {
		t.Fatal("旧配置应默认显示总时长")
	}
	if state, err := legacy.SetShowRemainingTime(true); err != nil || !state.ShowRemainingTime {
		t.Fatalf("保存剩余时长设置失败：%v", err)
	}
	restarted, err := NewAppService()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = restarted.close() })
	if !restarted.GetState().ShowRemainingTime {
		t.Fatal("重启后应保留剩余时长设置")
	}
	restarted.configPath = t.TempDir()
	if _, err := restarted.SetShowRemainingTime(false); err == nil || !restarted.GetState().ShowRemainingTime {
		t.Fatal("保存失败时应保留已保存的设置")
	}
}
