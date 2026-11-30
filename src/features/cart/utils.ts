import { BOOKING_LAPS_PER_SESSION } from '../../config/settings'
import type { CartLineItemMetadata, RocketRezCart } from '../../io/types'
import { getCartLineItemReadMetadataKey } from '../../utils/get-cart-line-item-metadata-key'

export type CartContents = {
  hasInsurance: boolean
  totalInsurance: number
  totalInsuranceQuantity: number
  hasCars: boolean
  totalCars: number
  totalLaps: number
  totalSessions: number
  insuranceSessions: number
  hasAddons: boolean
  totalAddons: number
  hasGiftCards: boolean
  totalGiftCards: number
  totalItems: number
  hasOnlyAddons: boolean
  hasOnlyGiftCards: boolean
  cartHasValidInsurance: boolean
  canSkipBooking: boolean
  insuranceQuantityMatchesInsuranceSessions: boolean
  hasOnlyRideAlongs: boolean
}

export const computeContents = (
  cartData: RocketRezCart | null,
  metadataList: CartLineItemMetadata[],
  chooseOnDriveDay: boolean | null
): CartContents => {
  const lineItems = cartData?.lineItems ?? []
  let insuranceCount = 0
  let insuranceQuantity = 0
  let carCount = 0
  let addonCount = 0
  let giftCardCount = 0
  let totalLaps = 0
  let totalSessions = 0
  let insuranceSessions = 0
  const chooseOnDriveDayValue = chooseOnDriveDay ?? false

  let rideAlongCarCount = 0
  let visibleItemCount = 0
  for (const lineItem of lineItems) {
    const key = getCartLineItemReadMetadataKey({ lineItem })
    const metadata = metadataList.find((m) => m.key === key)
    if (metadata?.isMulticar && lineItem.price === 0) {
      continue
    }
    visibleItemCount += 1
    const normalizedLineItemType = String(
      lineItem.productType ?? lineItem.type ?? ''
    ).toLowerCase()
    const isGiftCard =
      normalizedLineItemType === 'giftcard' ||
      normalizedLineItemType === 'gift_card' ||
      normalizedLineItemType === 'gift card' ||
      (metadata?.type != null &&
        String(metadata.type).toLowerCase().includes('gift')) ||
      (lineItem.name != null &&
        lineItem.name.toLowerCase().includes('gift card')) ||
      (metadata?.title != null &&
        metadata.title.toLowerCase().includes('gift card'))
    const inferredType =
      normalizedLineItemType === 'event'
        ? 'car'
        : normalizedLineItemType === 'insurance'
          ? 'insurance'
          : isGiftCard
            ? 'gift_card'
            : normalizedLineItemType === 'retail'
              ? 'addon'
              : null
    const itemType = isGiftCard ? 'gift_card' : (metadata?.type ?? inferredType)
    if (itemType === 'insurance') {
      insuranceCount += 1
      insuranceQuantity += lineItem.quantity
    } else if (itemType === 'gift_card') {
      giftCardCount += lineItem.quantity
    } else if (itemType === 'car') {
      carCount += 1
      const sessionsForItem =
        lineItem.quantity *
        (metadata?.isMulticar ? (metadata?.multicarCount ?? 1) : 1)
      totalSessions += sessionsForItem
      if (metadata?.isRideAlong !== true) {
        insuranceSessions += sessionsForItem
      }
      if (metadata?.isMulticar) {
        carCount -= 1
        carCount += metadata?.multicarCount ?? 1
      }
      const lapsPerSession = metadata?.properties?.lapsPerSession
      totalLaps +=
        sessionsForItem *
        (typeof lapsPerSession === 'number'
          ? lapsPerSession
          : BOOKING_LAPS_PER_SESSION)
      if (metadata?.isRideAlong === true) {
        rideAlongCarCount += 1
      }
    } else if (itemType === 'addon') {
      addonCount += lineItem.quantity
    }
  }

  const insuranceQuantityMatchesInsuranceSessions =
    insuranceQuantity === 0 || insuranceQuantity === insuranceSessions

  const hasOnlyRideAlongs = carCount > 0 && rideAlongCarCount === carCount

  const cartHasValidInsurance =
    insuranceQuantityMatchesInsuranceSessions || chooseOnDriveDayValue

  const hasOnlyAddons =
    lineItems.length > 0 &&
    addonCount > 0 &&
    carCount === 0 &&
    insuranceCount === 0

  const hasOnlyGiftCards =
    lineItems.length > 0 &&
    giftCardCount > 0 &&
    carCount === 0 &&
    insuranceCount === 0

  const canSkipBooking = hasOnlyAddons || hasOnlyGiftCards

  return {
    hasInsurance: insuranceCount > 0,
    totalInsurance: insuranceCount,
    totalInsuranceQuantity: insuranceQuantity,
    hasCars: carCount > 0,
    totalCars: carCount,
    totalLaps,
    totalSessions,
    insuranceSessions,
    hasAddons: addonCount > 0,
    totalAddons: addonCount,
    hasGiftCards: giftCardCount > 0,
    totalGiftCards: giftCardCount,
    totalItems: visibleItemCount,
    hasOnlyAddons,
    hasOnlyGiftCards,
    insuranceQuantityMatchesInsuranceSessions,
    cartHasValidInsurance,
    hasOnlyRideAlongs,
    canSkipBooking
  }
}
