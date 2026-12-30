'use client'

import clsx from 'clsx'
import { useTranslations } from 'next-intl'
import {
  type FC,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState
} from 'react'
import { useVideo, useVideoActions } from '../../core/video/use-video'
import { PauseIcon } from './icons/pause'
import { PlayIcon } from './icons/play'
import { SoundOffIcon } from './icons/sound-off'
import { SoundOnIcon } from './icons/sound-on'
import styles from './style.module.scss'

export type VideoControlsVariant = 'default' | 'ugc'

type Props = {
  uniqueVideoId: string
  className?: string
  variant?: VideoControlsVariant
}

const UgcPlaySvg = () => (
  <svg
    className={styles.ugcPlayIcon}
    width="22"
    height="22"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path d="M6.75 5.14v13.72a1 1 0 0 0 1.53.85l10.6-6.86a1 1 0 0 0 0-1.7L8.28 4.29A1 1 0 0 0 6.75 5.14Z" />
  </svg>
)

const UgcPauseSvg = () => (
  <svg
    className={styles.ugcPauseIcon}
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <rect x="6" y="4" width="4.5" height="16" rx="1.25" />
    <rect x="13.5" y="4" width="4.5" height="16" rx="1.25" />
  </svg>
)

export const CoreVideoControls: FC<Props> = ({
  uniqueVideoId,
  className,
  variant = 'default'
}) => {
  const status = useVideo(uniqueVideoId, (s) => s.status)
  const isMuted = useVideo(uniqueVideoId, (s) => s.muted)
  const videoElement = useVideo(uniqueVideoId, (s) => s.videoElement)
  const { play, pause, setMuted, setUserInteracted } =
    useVideoActions(uniqueVideoId)
  const t = useTranslations('core_video_controls')

  const [progress, setProgress] = useState(0)
  const isScrubbingRef = useRef(false)
  const progressBarRef = useRef<HTMLDivElement | null>(null)

  const isPlaying = status === 'playing'

  const onPlayPause = useCallback(
    (e?: ReactMouseEvent) => {
      e?.stopPropagation()
      setUserInteracted(true)
      if (isPlaying) {
        pause()
      } else {
        play()
      }
    },
    [isPlaying, pause, play, setUserInteracted]
  )

  const onToggleMute = useCallback(
    (e?: ReactMouseEvent) => {
      e?.stopPropagation()
      setUserInteracted(true)
      setMuted(!isMuted)
    },
    [isMuted, setMuted, setUserInteracted]
  )

  useEffect(() => {
    if (variant !== 'ugc' || !videoElement) {
      return
    }

    const syncProgress = () => {
      if (isScrubbingRef.current) {
        return
      }
      const duration = videoElement.duration
      if (Number.isFinite(duration) && duration > 0) {
        const pct = Math.max(
          0,
          Math.min(100, (videoElement.currentTime / duration) * 100)
        )
        setProgress(pct)
      } else {
        setProgress(0)
      }
    }

    syncProgress()

    const controller = new AbortController()
    const opts = { signal: controller.signal }
    videoElement.addEventListener('timeupdate', syncProgress, opts)
    videoElement.addEventListener('loadedmetadata', syncProgress, opts)
    videoElement.addEventListener('durationchange', syncProgress, opts)
    videoElement.addEventListener('seeked', syncProgress, opts)
    videoElement.addEventListener('ended', syncProgress, opts)

    return () => {
      controller.abort()
    }
  }, [variant, videoElement])

  const seekToClientX = useCallback(
    (clientX: number) => {
      const bar = progressBarRef.current
      if (!bar) {
        return
      }
      const rect = bar.getBoundingClientRect()
      if (rect.width <= 0) {
        return
      }
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
      setProgress(ratio * 100)

      if (
        videoElement &&
        Number.isFinite(videoElement.duration) &&
        videoElement.duration > 0
      ) {
        videoElement.currentTime = ratio * videoElement.duration
      }
    },
    [videoElement]
  )

  const handleProgressPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      e.stopPropagation()
      isScrubbingRef.current = true
      e.currentTarget.setPointerCapture(e.pointerId)
      seekToClientX(e.clientX)
    },
    [seekToClientX]
  )

  const handleProgressPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!isScrubbingRef.current) {
        return
      }
      e.stopPropagation()
      seekToClientX(e.clientX)
    },
    [seekToClientX]
  )

  const handleProgressPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!isScrubbingRef.current) {
        return
      }
      e.stopPropagation()
      isScrubbingRef.current = false
    },
    []
  )

  if (variant === 'ugc') {
    return (
      <div
        className={clsx(
          styles.ugcOverlay,
          isPlaying && styles['ugcOverlay--playing'],
          className
        )}
        onClick={onPlayPause}
      >
        <button
          type="button"
          className={styles.ugcMuteButton}
          onClick={onToggleMute}
          aria-label={isMuted ? t('aria.sound_on') : t('aria.sound_off')}
        >
          {isMuted ? <SoundOffIcon /> : <SoundOnIcon />}
        </button>

        <button
          type="button"
          className={clsx(
            styles.ugcPlayButton,
            isPlaying && styles['ugcPlayButton--playing']
          )}
          onClick={onPlayPause}
          aria-label={isPlaying ? t('aria.pause') : t('aria.play')}
        >
          {isPlaying ? <UgcPauseSvg /> : <UgcPlaySvg />}
        </button>

        <div
          className={clsx(styles.ugcProgressArea, 'swiper-no-swiping')}
          onClick={(e) => {
            e.stopPropagation()
          }}
        >
          <div
            ref={progressBarRef}
            role="slider"
            tabIndex={0}
            aria-label="Video progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress)}
            className={styles.ugcProgressBar}
            onPointerDown={handleProgressPointerDown}
            onPointerMove={handleProgressPointerMove}
            onPointerUp={handleProgressPointerUp}
            onPointerCancel={handleProgressPointerUp}
          >
            <div className={styles.ugcProgressTrack}>
              <div
                className={styles.ugcProgressFill}
                style={{ width: `${progress}%` }}
              />
              <span
                className={styles.ugcProgressThumb}
                style={{ left: `${progress}%` }}
              />
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className={clsx(styles.controls, className)}>
      <button
        type="button"
        className={styles.control}
        onClick={onPlayPause}
        aria-label={isPlaying ? t('aria.pause') : t('aria.play')}
      >
        {isPlaying ? <PauseIcon /> : <PlayIcon />}
      </button>

      <button
        type="button"
        className={styles.control}
        onClick={onToggleMute}
        aria-label={isMuted ? t('aria.sound_on') : t('aria.sound_off')}
      >
        {isMuted ? <SoundOffIcon /> : <SoundOnIcon />}
      </button>
    </div>
  )
}
