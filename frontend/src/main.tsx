import React from 'react'
import ReactDOM from 'react-dom/client'
import { createI18n } from '@videojs/react'
import zhCN from '@videojs/react/i18n/locales/zh-CN'
import App from './App'
import './index.css'

const { I18nProvider } = createI18n()

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <I18nProvider locale="zh-CN" translations={zhCN}>
      <App />
    </I18nProvider>
  </React.StrictMode>,
)
