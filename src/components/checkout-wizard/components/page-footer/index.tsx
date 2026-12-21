'use client'

import clsx from 'clsx'
import { useRouter } from 'next/navigation'
import { CoreCta } from '../../../core-cta'
import styles from './style.module.scss'

type FormState = {
  canSubmit: boolean
  isSubmitting: boolean
}

type FormWithSubscribe = {
  Subscribe: React.FC<{
    selector: (state: FormState) => [boolean, boolean]
    children: (values: [boolean, boolean]) => React.ReactNode
  }>
}

type Props = {
  title?: string
  subtitle?: string
  form?: FormWithSubscribe
  isPending?: boolean
  disabled?: boolean
  backText?: string
  backHref?: string | null
  submitText?: string
  savingText?: string
  className?: string
  onSubmit?: () => void
}

export const PageFooter: React.FC<Props> = ({
  title,
  subtitle,
  form,
  isPending = false,
  disabled = false,
  backText,
  backHref = null,
  submitText,
  savingText,
  className,
  onSubmit
}) => {
  const router = useRouter()

  const renderActions = (canSubmit: boolean, isSubmitting: boolean) => (
    <div className={styles.footer__actions}>
      {backText && (
        <CoreCta
          type="button"
          onClick={
            backHref
              ? undefined
              : () => {
                  router.back()
                }
          }
          href={backHref}
          layoutType="underline"
          styleType="black"
          sizeType="large"
          text={backText}
        />
      )}

      {submitText && (
        <CoreCta
          type={onSubmit ? 'button' : 'submit'}
          onClick={onSubmit}
          disabled={!canSubmit || isSubmitting || isPending || disabled}
          className={styles.footer__submit}
          href={null}
          layoutType="button"
          styleType="orange"
          sizeType="small"
          text={isPending ? (savingText ?? submitText) : submitText}
        />
      )}
    </div>
  )

  return (
    <div className={clsx(styles.footer, className)}>
      {(title || subtitle) && (
        <div className={styles.footer__content}>
          {title && <p className={styles.footer__title}>{title}</p>}
          {subtitle && <p className={styles.footer__subtitle}>{subtitle}</p>}
        </div>
      )}

      {form ? (
        <form.Subscribe
          selector={(state) => [state.canSubmit, state.isSubmitting]}
        >
          {([canSubmit, isSubmitting]) =>
            renderActions(canSubmit, isSubmitting)
          }
        </form.Subscribe>
      ) : (
        renderActions(true, false)
      )}
    </div>
  )
}
