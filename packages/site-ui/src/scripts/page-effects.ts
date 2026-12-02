const root = document.documentElement
const themeButtons = document.querySelectorAll<HTMLButtonElement>('[data-theme-toggle]')
for (const button of themeButtons) {
  button.setAttribute('aria-pressed', String(root.dataset.theme === 'dark'))
  button.addEventListener('click', (event) => {
    const next = root.dataset.theme === 'light' ? 'dark' : 'light'
    const apply = () => {
      root.dataset.theme = next
      for (const control of themeButtons) {
        control.setAttribute('aria-pressed', String(next === 'dark'))
      }
      try {
        localStorage.setItem('weapp-theme', next)
      }
      catch { /* The current page still changes theme. */ }
    }
    if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      apply()
      return
    }
    const rect = button.getBoundingClientRect()
    const x = event.detail ? event.clientX : rect.left + rect.width / 2
    const y = event.detail ? event.clientY : rect.top + rect.height / 2
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
    const transition = document.startViewTransition(apply)
    void transition.ready.then(() => {
      root.animate({ clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] }, {
        duration: 480,
        easing: 'cubic-bezier(.22, 1, .36, 1)',
        pseudoElement: '::view-transition-new(root)',
      })
    }).catch(() => { /* A subsequent navigation can skip the visual transition. */ })
  })
}

const progress = document.querySelector<HTMLElement>('.scroll-progress')
let timer = 0
addEventListener('scroll', () => {
  root.classList.add('is-scrolling')
  clearTimeout(timer)
  timer = window.setTimeout(() => root.classList.remove('is-scrolling'), 700)
  if (progress) {
    progress.style.transform = `scaleX(${Math.min(1, Math.max(0, scrollY / Math.max(1, root.scrollHeight - innerHeight)))})`
  }
}, { passive: true })
addEventListener('pointermove', event => root.classList.toggle('scrollbar-hover', event.pointerType !== 'touch' && event.clientX >= root.clientWidth - 16), { passive: true })
root.addEventListener('pointerleave', () => root.classList.remove('scrollbar-hover'))

const menu = document.querySelector<HTMLDetailsElement>('[data-mobile-menu]')
if (menu) {
  document.addEventListener('click', (event) => {
    if (menu.open && event.target instanceof Node && !menu.contains(event.target)) {
      menu.open = false
    }
  })
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && menu.open) {
      menu.open = false
      menu.querySelector('summary')?.focus()
    }
  })
}
