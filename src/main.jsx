import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { Toaster } from 'react-hot-toast'
import { LazyMotion, MotionConfig, MotionGlobalConfig } from 'framer-motion'
import App from './App'
import './index.css'
import { ThemeProvider } from './context/ThemeContext'
import { AuthProvider } from './context/AuthContext'

// Reduced motion turns every Framer animation off (fades included), not only movement
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
const applyReducedMotion = () => { MotionGlobalConfig.skipAnimations = reducedMotion.matches }
applyReducedMotion()
reducedMotion.addEventListener?.('change', applyReducedMotion)

// Components use the small `m` element; the animation code itself loads in its own chunk after
// first paint (strict: a full `motion` element anywhere would throw, so it can't creep back in)
const importMotionFeatures = () => import('./theme/motionFeatures').then((mod) => mod.default)
// A failed fetch of that chunk (a flaky connection) is retried once after a moment: until it loads,
// every `m` element sits at its `initial` state, which for most entrances means invisible
const loadMotionFeatures = () =>
  importMotionFeatures().catch(() => new Promise((resolve) => { setTimeout(resolve, 1200) }).then(importMotionFeatures))

ReactDOM.createRoot(document.getElementById('root')).render(
  <BrowserRouter>
    <LazyMotion features={loadMotionFeatures} strict>
    <MotionConfig reducedMotion="user">
    <ThemeProvider>
      <AuthProvider>
        <App />
        <Toaster
          position="bottom-center"
          toastOptions={{
            className: 'toast-bar',
            style: {
              background: 'rgb(var(--ink))',
              color: 'rgb(var(--ground))',
              borderRadius: '999px',
              padding: '10px 18px',
              fontFamily: 'Archivo, system-ui, sans-serif',
              fontWeight: 600,
              fontSize: '14px',
            },
            success: { iconTheme: { primary: 'rgb(var(--ok))', secondary: 'rgb(var(--ground))' } },
            error: { iconTheme: { primary: 'rgb(var(--danger))', secondary: 'rgb(var(--ground))' } },
          }}
        />
      </AuthProvider>
    </ThemeProvider>
    </MotionConfig>
    </LazyMotion>
  </BrowserRouter>
)
