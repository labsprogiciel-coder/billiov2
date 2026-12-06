import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, RouterProvider } from 'react-router-dom'
import * as Sentry from '@sentry/react'
import posthog from 'posthog-js'
// Fonts are self-hosted (no render-blocking third-party CSS). 800 and the
// 400 italic are in use (headings, .pp-words, .ie-later, <em> in rich text).
// Source Sans 3 is the UI font of the v2 look (html[data-ui="v2"] --font-sans).
import '@fontsource/source-sans-3/400.css'
import '@fontsource/source-sans-3/500.css'
import '@fontsource/source-sans-3/600.css'
import '@fontsource/source-sans-3/700.css'
import '@fontsource/source-sans-3/800.css'
import '@fontsource/source-sans-3/400-italic.css'
// Plus Jakarta Sans stays for the invoice previews (.tp-paper) and the base look.
import '@fontsource/plus-jakarta-sans/400.css'
import '@fontsource/plus-jakarta-sans/500.css'
import '@fontsource/plus-jakarta-sans/600.css'
import '@fontsource/plus-jakarta-sans/700.css'
import '@fontsource/plus-jakarta-sans/800.css'
import '@fontsource/plus-jakarta-sans/400-italic.css'
import './index.css'
import App from '@/App.tsx'
import { applyUiV2 } from '@/lib/ui-v2'

// Before the first render, so the new look applies from the first paint
applyUiV2()

if (import.meta.env.VITE_POSTHOG_KEY) {
  posthog.init(import.meta.env.VITE_POSTHOG_KEY, {
    api_host: import.meta.env.VITE_POSTHOG_HOST ?? 'https://app.posthog.com',
    person_profiles: 'identified_only',
    defaults: '2026-05-30',
    capture_pageview: true,
    capture_pageleave: true,
  })
}

Sentry.init({
  dsn: import.meta.env.VITE_SENTRY_DSN,
  environment: import.meta.env.MODE,
  enabled: !!import.meta.env.VITE_SENTRY_DSN,
  integrations: [
    Sentry.browserTracingIntegration(),
    Sentry.replayIntegration(),
  ],
  tracesSampleRate: 1.0,
  replaysSessionSampleRate: 0.1,
  replaysOnErrorSampleRate: 1.0,
})

// A data router, so a page can hold back a navigation (useBlocker): the
// invoice editor asks before unsaved changes are left (PRO-184). The app's
// own <Routes> sit under one catch-all route.
const router = createBrowserRouter([{ path: '*', element: <App /> }])

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
)
