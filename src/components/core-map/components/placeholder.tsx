import { type FC, memo } from 'react'
import styles from '../style.module.scss'

export const MapPlaceholderComponent: FC<{
  lat: number
  lng: number
  zoom: number
  aspectRatio: string
  showStaticImage: boolean
}> = ({ aspectRatio }) => {
  return (
    <div className={styles.placeholder} style={{ aspectRatio }}>
      <img
        src="/images/us-city-map.svg"
        alt="Xtreme Xperience US track locations map"
        className={styles.placeholder__image}
        loading="lazy"
      />
    </div>
  )
}

export const MapPlaceholder = memo(MapPlaceholderComponent)
