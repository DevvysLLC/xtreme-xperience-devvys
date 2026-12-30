'use client'

import clsx from 'clsx'
import type { FC } from 'react'
import { getSectionId } from '../../core/string/get-section-id'
import { getSectionConfigClasses } from '../../utils/get-section-config-classes'
import { getSectionConfigStyles } from '../../utils/get-section-config-styles'
import { TrackFinder } from './components/track-finder'
import type { SectionEventFinderFragment } from './section-event-finder.typegen'
import styles from './style.module.scss'

export type Props = {
  data: SectionEventFinderFragment
  isFirstSection?: boolean
}

export const SectionEventFinder: FC<Props> = ({ data, isFirstSection }) => {
  const { config, id, title } = data

  return (
    <section
      id={getSectionId(config?.customId, id)}
      className={clsx(
        styles.section,
        styles['section--border-top'],
        ...getSectionConfigClasses(config, styles)
      )}
      style={getSectionConfigStyles(config)}
      data-ga-section-name="section-event-finder"
    >
      <TrackFinder title={title} isFirstSection={isFirstSection} />
    </section>
  )
}
