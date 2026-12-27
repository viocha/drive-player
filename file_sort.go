package main

import "errors"

const defaultFileSort = "name-asc"

func validFileSort(value string) bool {
	switch value {
	case "name-asc", "name-desc", "size-asc", "size-desc", "modifiedAt-asc", "modifiedAt-desc":
		return true
	default:
		return false
	}
}

func (s *AppService) SetFileSort(value string) (AppState, error) {
	if !validFileSort(value) {
		return AppState{}, errors.New("无效的文件排序设置")
	}
	s.mu.Lock()
	config := s.config
	config.FileSort = value
	if err := s.saveConfig(config); err != nil {
		s.mu.Unlock()
		return AppState{}, err
	}
	s.config = config
	s.mu.Unlock()
	return s.GetState(), nil
}
