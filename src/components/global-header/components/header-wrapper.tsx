'use client'
import clsx from 'clsx'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useHeader } from '../context/header-context'
import styles from '../style.module.scss'

type Props = {
  children: ReactNode
}

export const HeaderWrapper = ({ children }: Props) => {
  const {
    isAnnouncementBarOpen,
    isScrolled,
    isOffscreen,
    isHeaderTransparent,
    isSearchDrawerOpen,
    isMegaMenuOpen
  } = useHeader()
  const headerRef = useRef<HTMLElement>(null)
  const [headerHeight, setHeaderHeight] = useState<number | null>(null)

  useEffect(() => {
    const headerEl = headerRef.current
    if (!headerEl) {
      return
    }

    const updateHeight = () => {
      const nextHeight = Math.ceil(headerEl.getBoundingClientRect().height)
      if (nextHeight > 0) {
        setHeaderHeight(nextHeight)
        document.documentElement.style.setProperty(
          '--header-height',
          `${nextHeight}px`
        )
      }
    }

    updateHeight()
    const observer = new ResizeObserver(updateHeight)
    observer.observe(headerEl)

    return () => {
      observer.disconnect()
    }
  }, [isAnnouncementBarOpen])

  const headerClassName = clsx(
    styles.header,
    isHeaderTransparent && styles['header--transparent'],
    isScrolled && styles['header--scrolled'],
    (isOffscreen || isSearchDrawerOpen) && styles['header--offscreen']
  )

  return (
    <>
      <div
        className={clsx(
          styles.header__spacer,
          isHeaderTransparent && styles['header__spacer--transparent'],
          !isAnnouncementBarOpen && styles['header__spacer--noAnnouncementBar']
        )}
        style={
          !isHeaderTransparent && headerHeight != null
            ? { height: `${headerHeight}px` }
            : undefined
        }
      />
      <div
        className={clsx(
          styles.header__overlay,
          isMegaMenuOpen && styles['header__overlay--open']
        )}
      />
      <header ref={headerRef} className={headerClassName}>
        {children}
      </header>
    </>
  )
}
