'use client'

import { usePathname, useRouter } from 'next/navigation'
import {
  type FC,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { ROUTES } from '../../../../config/routes'
import { logger } from '../../../../core/logger/logger'
import { useCheckoutWithCart } from '../../../../features/checkout'
import { CoreLoadingGuard } from '../../../core-loading-guard'
import { isSubmittedPageValid } from '../../../wizard-contract'
import {
  checkoutWizardConfig,
  getNextPagePath,
  getRedirectPathIfNeeded
} from '../../config'

const getUrlPaymentStatus = (): 'success' | 'failed' | null => {
  if (typeof window === 'undefined') {
    return null
  }
  const status = new URLSearchParams(window.location.search)
    .get('payment_status')
    ?.toLowerCase()
  return status === 'success' || status === 'failed' ? status : null
}

type Props = { children: ReactNode }

export const CheckoutWizardGuard: FC<Props> = ({ children }) => {
  const router = useRouter()
  const pathname = usePathname()
  const { checkout, cart, isLoading } = useCheckoutWithCart()

  const target = useMemo(
    () => getRedirectPathIfNeeded(pathname, checkout ?? null),
    [pathname, checkout]
  )

  const [ready, setReady] = useState(false)
  const handledSubmitAtByPageRef = useRef<Record<string, string | null>>({})
  // Read synchronously during initial render BEFORE child effects (PaymentV2)
  // strip ?payment_status=... from the URL via history.replaceState.
  const paymentRedirectStatusRef = useRef<'success' | 'failed' | null>(
    getUrlPaymentStatus()
  )

  // Complete page is post-checkout — cart is intentionally cleared after payment
  const isCompletePage = pathname.startsWith('/checkout/complete')

  useEffect(() => {
    if (isCompletePage) {
      logger.info(
        { pathname },
        'checkout-wizard-guard: complete page detected, skipping guard redirects'
      )
      setReady(true)
      return
    }

    // Handle full-page payment gateway redirects (e.g., Affirm returning with
    // ?payment_status=success&order_id=... or ?payment_status=failed).
    // Do not redirect to HOME or /checkout/contacts while handling the return.
    const urlPaymentStatus = getUrlPaymentStatus()
    if (urlPaymentStatus) {
      paymentRedirectStatusRef.current = urlPaymentStatus
      if (pathname !== ROUTES.CHECKOUT.PAYMENT) {
        logger.info(
          { pathname, paymentStatus: urlPaymentStatus },
          'checkout-wizard-guard: forwarding payment redirect params to payment page'
        )
        router.replace(`${ROUTES.CHECKOUT.PAYMENT}${window.location.search}`)
        setReady(false)
        return
      }
    } else if (pathname !== ROUTES.CHECKOUT.PAYMENT) {
      // User manually navigated away (e.g., clicked Back to /checkout/contacts)
      paymentRedirectStatusRef.current = null
    }

    const activePaymentStatus = paymentRedirectStatusRef.current
    if (activePaymentStatus && pathname === ROUTES.CHECKOUT.PAYMENT) {
      if (
        activePaymentStatus === 'failed' &&
        !isLoading &&
        cart.contents.totalItems === 0
      ) {
        router.replace(ROUTES.FRONTEND.HOME)
        setReady(false)
        return
      }

      logger.info(
        { pathname, paymentStatus: activePaymentStatus },
        'checkout-wizard-guard: payment redirect detected on payment page, letting PaymentV2 handle it'
      )
      setReady(true)
      return
    }

    if (isLoading) {
      logger.info(
        {
          pathname,
          totalItems: cart.contents.totalItems
        },
        'checkout-wizard-guard: Waiting for cart data to load'
      )
      setReady(false)
      return
    }

    // If cart is empty redirect to home page
    if (cart.contents.totalItems === 0) {
      logger.info(
        {
          pathname,
          totalItems: cart.contents.totalItems
        },
        'checkout-wizard-guard: Redirecting to booking home (cart is empty)'
      )
      router.replace(ROUTES.FRONTEND.HOME)
      setReady(false)
      return
    }

    if (target && target !== pathname) {
      logger.info(
        { pathname, target },
        'checkout-wizard-guard: redirecting to target path'
      )
      setReady(false)
      router.replace(target)
      return
    }

    const enabledPages = checkoutWizardConfig.pages.filter(
      (page) => page.enabled
    )
    const currentIndex = enabledPages.findIndex(
      (page) => page.path === pathname
    )
    const currentPage = enabledPages[currentIndex]
    if (currentPage) {
      const currentPageState =
        currentPage.id === 'details' ? checkout?.details : checkout?.payment
      const currentPageIsSubmittedAndValid =
        isSubmittedPageValid(currentPageState)
      const currentPageSubmitAt = currentPageState?.lastSubmittedAt ?? null
      const hasSeenCurrentPage = Object.hasOwn(
        handledSubmitAtByPageRef.current,
        currentPage.id
      )

      if (!hasSeenCurrentPage) {
        logger.info(
          { pathname, pageId: currentPage.id, currentPageSubmitAt },
          'checkout-wizard-guard: first visit for page'
        )
        handledSubmitAtByPageRef.current[currentPage.id] = currentPageSubmitAt
        setReady(true)
        return
      }

      const lastHandledSubmitAt =
        handledSubmitAtByPageRef.current[currentPage.id] ?? null
      const hasNewSubmitEvent = Boolean(
        currentPageSubmitAt && currentPageSubmitAt !== lastHandledSubmitAt
      )
      const completedOrderId = checkout?.payment?.value

      if (
        pathname === ROUTES.CHECKOUT.PAYMENT &&
        hasNewSubmitEvent &&
        currentPageIsSubmittedAndValid &&
        completedOrderId
      ) {
        logger.info(
          { pathname, pageId: currentPage.id, completedOrderId },
          'checkout-wizard-guard: redirecting to complete page after payment submit'
        )
        handledSubmitAtByPageRef.current[currentPage.id] = currentPageSubmitAt
        setReady(false)
        router.replace(ROUTES.CHECKOUT.COMPLETE(completedOrderId))
        return
      }

      if (hasNewSubmitEvent && currentPageIsSubmittedAndValid) {
        logger.info(
          { pathname, pageId: currentPage.id, currentPageSubmitAt },
          'checkout-wizard-guard: redirecting to next page after submit'
        )
        handledSubmitAtByPageRef.current[currentPage.id] = currentPageSubmitAt
        const nextPath = getNextPagePath(pathname)
        if (nextPath && nextPath !== pathname) {
          logger.info(
            { pathname, nextPath },
            'checkout-wizard-guard: next path found, redirecting'
          )
          setReady(false)
          router.replace(nextPath)
          return
        }

        logger.info(
          { pathname, nextPath },
          'checkout-wizard-guard: next path missing, staying on current page'
        )
      }

      if (!hasNewSubmitEvent) {
        logger.info(
          { pathname, pageId: currentPage.id, currentPageSubmitAt },
          'checkout-wizard-guard: no new submit event, staying on current page'
        )
      } else if (!currentPageIsSubmittedAndValid) {
        logger.info(
          { pathname, pageId: currentPage.id, currentPageIsSubmittedAndValid },
          'checkout-wizard-guard: submit event ignored because page is not submitted and valid'
        )
      }
    } else {
      logger.info(
        { pathname },
        'checkout-wizard-guard: current path is not a wizard page'
      )
    }

    logger.info({ pathname }, 'checkout-wizard-guard: guard ready')
    setReady(true)
  }, [
    cart.contents.totalItems,
    checkout?.details,
    checkout?.payment,
    isCompletePage,
    isLoading,
    pathname,
    target,
    router
  ])

  if (!ready) {
    return (
      <>
        {children}
        <CoreLoadingGuard />
      </>
    )
  }

  return <>{children}</>
}
