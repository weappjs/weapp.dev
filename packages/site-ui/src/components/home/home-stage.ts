/** Plain fragment links and visible articles become a keyboard-operated tabset. */
export function enhanceStage(section: HTMLElement, initial: number) {
  const list = section.querySelector<HTMLElement>('[data-tabs]')!
  const tabs = [...list.querySelectorAll<HTMLAnchorElement>('a')]
  const panels = tabs.map(tab => document.getElementById(tab.hash.slice(1))!)
  const motion = matchMedia('(prefers-reduced-motion: no-preference)')
  list.setAttribute('role', 'tablist')
  list.setAttribute('aria-orientation', 'vertical')
  function select(index: number, animate = true) {
    tabs.forEach((tab, i) => {
      const selected = index === i
      tab.tabIndex = selected ? 0 : -1
      tab.setAttribute('aria-selected', String(selected))
      tab.classList.toggle('active', selected)
      panels[i]!.hidden = !selected
    })
    if (animate && location.hash && tabs.some(tab => tab.hash === location.hash)) {
      history.replaceState(history.state, '', tabs[index]!.hash)
    }
    if (animate && motion.matches) {
      const panel = panels[index]!
      panel.getAnimations().forEach(animation => animation.cancel())
      panel.animate([{ opacity: 0.4, filter: 'blur(5px)', scale: '0.98' }, { opacity: 1, filter: 'blur(0)', scale: '1' }], { duration: 240, easing: 'ease-out' })
    }
  }
  tabs.forEach((tab, i) => {
    const panel = panels[i]!
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-controls', panel.id)
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', tab.id)
    tab.addEventListener('click', (event) => {
      event.preventDefault()
      select(i)
    })
    tab.addEventListener('keydown', (event) => {
      let target: number
      switch (event.key) {
        case 'ArrowDown':
        case 'ArrowRight':
          target = (i + 1) % tabs.length
          break
        case 'ArrowUp':
        case 'ArrowLeft':
          target = (i + tabs.length - 1) % tabs.length
          break
        case 'Home':
          target = 0
          break
        case 'End':
          target = tabs.length - 1
          break
        case ' ':
          event.preventDefault()
          select(i)
          return
        default:
          return
      }
      event.preventDefault()
      tabs[target]!.focus()
      select(target)
    })
    tab.addEventListener('pointermove', (event) => {
      if (!motion.matches || event.pointerType !== 'mouse') {
        return
      }
      const bounds = tab.getBoundingClientRect()
      tab.style.setProperty('--sx', `${event.clientX - bounds.left}px`)
      tab.style.setProperty('--sy', `${event.clientY - bounds.top}px`)
    })
  })
  const linked = tabs.findIndex(tab => tab.hash === location.hash)
  select(linked === -1 ? initial : linked, false)
  window.addEventListener('hashchange', () => {
    const i = tabs.findIndex(tab => tab.hash === location.hash)
    if (i !== -1) {
      select(i)
      panels[i]!.scrollIntoView({ block: 'nearest' })
    }
  })
  for (const card of section.querySelectorAll<HTMLElement>('[data-tilt]')) {
    card.addEventListener('pointermove', (event) => {
      if (!motion.matches || event.pointerType !== 'mouse') {
        return
      }
      const rect = card.getBoundingClientRect()
      card.style.transform = `rotateX(${(0.5 - (event.clientY - rect.top) / rect.height) * 5.5}deg) rotateY(${((event.clientX - rect.left) / rect.width - 0.5) * 5.5}deg)`
    })
    card.addEventListener('pointerleave', () => card.style.removeProperty('transform'))
  }
}
