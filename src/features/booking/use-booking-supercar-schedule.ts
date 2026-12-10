'use client'

import { useCallback } from 'react'
import type { BookingConfigFragment } from '../../core/dato/fragments/booking-config.typegen'
import { RocketRezScheduleStatus } from '../../io/schemas'
import type { RocketRezEventScheduleItem } from '../../io/types'
import { getRateTypePrice } from '../../utils/get-rate-type-price'
import { isScheduleSoldOut } from '../../utils/is-schedule-sold-out'

type SupercarGroup = BookingConfigFragment['supercars'][number]['supercars']

const APEX_PACKAGE_PARENT_RATE_ID = 334
const APEX_PACKAGE_CHILD_RATE_IDS = [263, 39, 37, 264] as const
const ITALIAN_TITANS_PACKAGE_PARENT_RATE_ID = 380
const ITALIAN_TITANS_PACKAGE_CHILD_RATE_IDS = [360] as const

/**
 * Resolves all rate IDs for a supercar, dynamically detecting packages by category.
 */
export const getRequiredRateIdsForSupercar = (
  schedule: RocketRezEventScheduleItem,
  rocketRezSeatTypeId: number,
  isMulticar: boolean
): number[] => {
  if (!isMulticar) {
    return [rocketRezSeatTypeId]
  }

  let categoryName: string | null = null
  let selectedRateName: string | null = null
  for (const seatType of schedule.seatTypes ?? []) {
    if (!seatType) {
      continue
    }
    for (const rate of seatType.rates ?? []) {
      if (rate.id === rocketRezSeatTypeId) {
        categoryName = rate.category ?? null
        selectedRateName = rate.name ?? null
        break
      }
    }
    if (categoryName) {
      break
    }
  }

  // Apex Package uses explicit $0 "NA - Package" child car rates (which live in "Prebook",
  // while the Apex parent rate lives in "Podium Package").
  if (
    rocketRezSeatTypeId === APEX_PACKAGE_PARENT_RATE_ID ||
    selectedRateName?.toLowerCase().includes('apex')
  ) {
    return Array.from(
      new Set([rocketRezSeatTypeId, ...APEX_PACKAGE_CHILD_RATE_IDS])
    )
  }

  // Italian Titans Package (Ferrari 296 GTB parent 380 + Lamborghini Temerario $0 child 360).
  if (
    rocketRezSeatTypeId === ITALIAN_TITANS_PACKAGE_PARENT_RATE_ID ||
    selectedRateName?.toLowerCase().includes('italian titan')
  ) {
    return Array.from(
      new Set([rocketRezSeatTypeId, ...ITALIAN_TITANS_PACKAGE_CHILD_RATE_IDS])
    )
  }

  if (!categoryName) {
    return [rocketRezSeatTypeId]
  }

  const rateIds: number[] = []
  const cleanedCategory = categoryName.trim().toLowerCase()
  const isThirdParty = !!selectedRateName?.toLowerCase().includes('third party')

  for (const seatType of schedule.seatTypes ?? []) {
    if (!seatType) {
      continue
    }
    for (const rate of seatType.rates ?? []) {
      if (rate.category?.trim().toLowerCase() === cleanedCategory) {
        const rateNameLower = rate.name?.toLowerCase() || ''
        const isRateThirdParty = rateNameLower.includes('third party')

        // Disambiguate packages that share the same category
        const packageIdentifiers = [
          'podium',
          'apex',
          'track attack',
          'italian legend',
          'italian titan',
          'drive the fleet',
          'porsche gt'
        ]

        const selectedPackages = packageIdentifiers.filter((pkg) =>
          selectedRateName?.toLowerCase().includes(pkg)
        )
        const matchedPackages = packageIdentifiers.filter((pkg) =>
          rateNameLower.includes(pkg)
        )

        const isFleetPackage = selectedPackages.includes('drive the fleet')

        let belongsToAnotherPackage = false
        if (matchedPackages.length > 0 && selectedPackages.length > 0) {
          const sharesPackage = matchedPackages.some((pkg) =>
            selectedPackages.includes(pkg)
          )

          // "Drive the Fleet" is known to sloppily reuse rates named after other packages
          if (!sharesPackage && !isFleetPackage) {
            belongsToAnotherPackage = true
          }
        }

        if (belongsToAnotherPackage) {
          continue
        }

        if (isThirdParty === isRateThirdParty) {
          // EXCLUDE unwanted rate types that shouldn't block booking a driving package
          if (
            rateNameLower.includes('ride along') ||
            rateNameLower.includes('corporate rate') ||
            rateNameLower.includes('at-track price') ||
            rateNameLower.includes('hellcat')
          ) {
            continue
          }

          // For Drive the Fleet (which shares the "Prebook" category), only attach
          // dedicated $0 "NA - Package | ... | Package Price" child rates (including
          // Lamborghini Temerario ID 360 when present on the event schedule).
          if (
            isFleetPackage &&
            rate.id !== rocketRezSeatTypeId &&
            !rateNameLower.includes('package')
          ) {
            continue
          }

          // Only attach $0 component child rates to a package — never full-price single-car rates
          // (e.g. Drive the Fleet shares the "Prebook" category with priced single-car Online Price rates).
          if (rate.id !== rocketRezSeatTypeId) {
            const participantRateType =
              rate.rateTypes?.find((rt) => rt.type === 'Participant') ??
              rate.rateTypes?.[0]
            const childRatePrice =
              participantRateType?.overridePrice ??
              participantRateType?.dynamicPrice ??
              participantRateType?.defaultPrice ??
              participantRateType?.price ??
              0
            if (childRatePrice > 0) {
              continue
            }
          }

          rateIds.push(rate.id)
        }
      }
    }
  }

  return rateIds.length > 0
    ? Array.from(new Set(rateIds))
    : [rocketRezSeatTypeId]
}

/**
 * Supercar schedule utilities
 *
 * - Calculate effective prices from schedules
 * - Check if schedule is sold out
 * - Get available status from RocketRez data
 * - Handle multi-rate packages
 */
export const useBookingSupercarSchedule = () => {
  const getEffectivePrice = useCallback(
    (schedule: RocketRezEventScheduleItem, rateId?: number) => {
      if (!schedule.seatTypes || schedule.seatTypes.length === 0) {
        return 0
      }

      if (rateId) {
        for (const seatType of schedule.seatTypes) {
          if (!seatType?.rates) {
            continue
          }

          const rate = seatType.rates.find((r) => r.id === rateId)
          if (!rate) {
            continue
          }

          const participantRateType = rate.rateTypes.find(
            (rt) =>
              rt.type === 'Participant' &&
              (rt.overridePrice != null ||
                rt.dynamicPrice != null ||
                rt.defaultPrice != null ||
                rt.price != null)
          )

          if (participantRateType) {
            return (
              participantRateType.overridePrice ??
              participantRateType.dynamicPrice ??
              participantRateType.defaultPrice ??
              participantRateType.price ??
              0
            )
          }
        }
        return 0
      }

      const seatType = schedule.seatTypes[0]
      if (!seatType?.rates || seatType.rates.length === 0) {
        return 0
      }

      const rate = seatType.rates[0]
      if (!rate) {
        return 0
      }

      const participantRateType = rate.rateTypes.find(
        (rt) =>
          rt.type === 'Participant' &&
          (rt.overridePrice != null ||
            rt.dynamicPrice != null ||
            rt.defaultPrice != null ||
            rt.price != null)
      )

      return (
        participantRateType?.overridePrice ??
        participantRateType?.dynamicPrice ??
        participantRateType?.defaultPrice ??
        participantRateType?.price ??
        0
      )
    },
    []
  )

  const getCompareAtPrice = useCallback(
    (schedule: RocketRezEventScheduleItem, rateId?: number) => {
      if (!schedule.seatTypes || schedule.seatTypes.length === 0) {
        return null
      }

      if (rateId) {
        for (const seatType of schedule.seatTypes) {
          if (!seatType?.rates) {
            continue
          }

          const rate = seatType.rates.find((r) => r.id === rateId)
          if (!rate) {
            continue
          }

          const participantRateType = rate.rateTypes.find(
            (rt) =>
              rt.type === 'Participant' &&
              (rt.overridePrice != null ||
                rt.dynamicPrice != null ||
                rt.defaultPrice != null ||
                rt.price != null)
          )

          if (participantRateType) {
            return getRateTypePrice(participantRateType)?.compareAtPrice ?? null
          }
        }
        return null
      }

      const seatType = schedule.seatTypes[0]
      if (!seatType?.rates || seatType.rates.length === 0) {
        return null
      }

      const rate = seatType.rates[0]
      if (!rate) {
        return null
      }

      const participantRateType = rate.rateTypes.find(
        (rt) =>
          rt.type === 'Participant' &&
          (rt.overridePrice != null ||
            rt.dynamicPrice != null ||
            rt.defaultPrice != null ||
            rt.price != null)
      )

      return getRateTypePrice(participantRateType)?.compareAtPrice ?? null
    },
    []
  )

  const isSoldOut = useCallback(
    (
      schedule: RocketRezEventScheduleItem,
      rateId?: number,
      isMulticar = false
    ) => {
      const { scheduleStatus } = schedule
      const effectivePrice = getEffectivePrice(schedule, rateId)

      if (
        scheduleStatus !== RocketRezScheduleStatus.AVAILABLE ||
        effectivePrice <= 0
      ) {
        return true
      }

      if (rateId && isMulticar) {
        const requiredRateIds = getRequiredRateIdsForSupercar(
          schedule,
          rateId,
          true
        )
        return isScheduleSoldOut(schedule, requiredRateIds)
      }

      return false
    },
    [getEffectivePrice]
  )

  const getLowestPrice = useCallback(
    (
      schedules: RocketRezEventScheduleItem[] | undefined,
      supercars?: SupercarGroup
    ) => {
      if (!schedules || schedules.length === 0) {
        return null
      }

      const rateIds =
        supercars && supercars.length > 0
          ? supercars.map((s) => Number.parseInt(s.rocketRezSeatTypeId, 10))
          : []

      let filteredSchedules = schedules
      if (rateIds.length > 0) {
        filteredSchedules = schedules.filter((schedule) => {
          if (!schedule.seatTypes || schedule.seatTypes.length === 0) {
            return false
          }

          const hasMatchingRate = schedule.seatTypes.some((seatType) => {
            if (!seatType?.rates || seatType.rates.length === 0) {
              return false
            }
            return seatType.rates.some((rate) => rateIds.includes(rate.id))
          })

          return hasMatchingRate
        })
      }

      if (filteredSchedules.length === 0) {
        return null
      }

      const schedulePrices = filteredSchedules.flatMap((schedule) => {
        if (!schedule.seatTypes || schedule.seatTypes.length === 0) {
          return []
        }

        const allRates: {
          rate: { id: number }
          seatType: { available?: number | null }
        }[] = []

        for (const seatType of schedule.seatTypes) {
          if (!seatType?.rates || seatType.rates.length === 0) {
            continue
          }

          for (const rate of seatType.rates) {
            if (rateIds.length > 0 && !rateIds.includes(rate.id)) {
              continue
            }
            allRates.push({ rate, seatType })
          }
        }

        if (allRates.length === 0) {
          return []
        }

        return allRates
          .map(({ rate }) => {
            const price = getEffectivePrice(schedule, rate.id)
            const soldOut = isSoldOut(schedule, rate.id)

            return soldOut ? null : { schedule, rateId: rate.id, price }
          })
          .filter(
            (
              item
            ): item is {
              schedule: RocketRezEventScheduleItem
              rateId: number
              price: number
            } => item !== null
          )
      })

      if (schedulePrices.length === 0) {
        return null
      }

      const prices = schedulePrices.map((item) => item.price)
      const lowestEffectivePrice = Math.min(...prices)

      const lowestPriceItem = schedulePrices.find(
        (item) => item.price === lowestEffectivePrice
      )

      return {
        price: lowestEffectivePrice,
        compareAtPrice: lowestPriceItem
          ? getCompareAtPrice(lowestPriceItem.schedule, lowestPriceItem.rateId)
          : null
      }
    },
    [getEffectivePrice, getCompareAtPrice, isSoldOut]
  )

  const lowestAvailablePrice = useCallback(
    (
      schedules: RocketRezEventScheduleItem[] | undefined,
      rateId: number,
      isMulticar = false
    ) => {
      if (!schedules || schedules.length === 0) {
        return null
      }

      const availableSchedulePrices = schedules
        .map((schedule) => {
          if (schedule.scheduleStatus !== RocketRezScheduleStatus.AVAILABLE) {
            return null
          }

          if (isMulticar) {
            const requiredRateIds = getRequiredRateIdsForSupercar(
              schedule,
              rateId,
              true
            )
            if (isScheduleSoldOut(schedule, requiredRateIds)) {
              return null
            }
          }

          const matchedSeatType = (schedule.seatTypes ?? []).find(
            (seatType) =>
              seatType?.available != null &&
              seatType.available > 0 &&
              (seatType.rates ?? []).some((rate) => rate.id === rateId)
          )

          if (!matchedSeatType) {
            return null
          }

          const matchedRate = (matchedSeatType.rates ?? []).find(
            (rate) => rate.id === rateId
          )
          const rateTypePrice = getRateTypePrice(matchedRate?.rateTypes?.[0])

          if (!rateTypePrice?.hasPrice) {
            return null
          }

          return {
            schedule,
            price: rateTypePrice.price,
            compareAtPrice: rateTypePrice.compareAtPrice
          }
        })
        .filter(
          (
            item
          ): item is {
            schedule: RocketRezEventScheduleItem
            price: number
            compareAtPrice: number | null
          } => item !== null
        )

      if (availableSchedulePrices.length === 0) {
        return null
      }

      const lowestPriceItem = availableSchedulePrices.reduce(
        (lowest, current) => (current.price < lowest.price ? current : lowest)
      )

      return {
        price: lowestPriceItem.price,
        compareAtPrice: lowestPriceItem.compareAtPrice
      }
    },
    []
  )

  const lowestAvailablePriceFromRates = useCallback(
    (
      schedules: RocketRezEventScheduleItem[] | undefined,
      rateIds: number[],
      isMulticar = false
    ) => {
      if (!schedules || schedules.length === 0) {
        return null
      }

      const normalizedRateIds = Array.from(
        new Set(
          rateIds.filter(
            (rateId) =>
              Number.isFinite(rateId) && !Number.isNaN(rateId) && rateId > 0
          )
        )
      )

      if (normalizedRateIds.length === 0) {
        const fallbackSchedulePrices = schedules
          .map((schedule) => {
            if (schedule.scheduleStatus !== RocketRezScheduleStatus.AVAILABLE) {
              return null
            }

            const fallbackPrices = (schedule.seatTypes ?? [])
              .filter(
                (seatType): seatType is NonNullable<typeof seatType> =>
                  seatType != null &&
                  seatType.available != null &&
                  seatType.available > 0
              )
              .flatMap((seatType) =>
                (seatType.rates ?? [])
                  .map((rate) => getRateTypePrice(rate.rateTypes?.[0]))
                  .filter(
                    (
                      price
                    ): price is NonNullable<
                      ReturnType<typeof getRateTypePrice>
                    > => Boolean(price?.hasPrice)
                  )
                  .map((price) => ({
                    price: price.price,
                    compareAtPrice: price.compareAtPrice
                  }))
              )

            if (fallbackPrices.length === 0) {
              return null
            }

            return fallbackPrices.reduce((lowest, current) =>
              current.price < lowest.price ? current : lowest
            )
          })
          .filter(
            (
              item
            ): item is {
              price: number
              compareAtPrice: number | null
            } => item !== null
          )

        if (fallbackSchedulePrices.length === 0) {
          return null
        }

        return fallbackSchedulePrices.reduce((lowest, current) =>
          current.price < lowest.price ? current : lowest
        )
      }

      const packageSchedulePrices = schedules
        .map((schedule) => {
          if (schedule.scheduleStatus !== RocketRezScheduleStatus.AVAILABLE) {
            return null
          }

          const pricesForMatchedRates = normalizedRateIds
            .map((rateId) => {
              if (isMulticar) {
                const requiredRateIds = getRequiredRateIdsForSupercar(
                  schedule,
                  rateId,
                  true
                )
                if (isScheduleSoldOut(schedule, requiredRateIds)) {
                  return null
                }
              }

              const matchedSeatType = (schedule.seatTypes ?? []).find(
                (seatType) =>
                  seatType?.available != null &&
                  seatType.available > 0 &&
                  (seatType.rates ?? []).some((rate) => rate.id === rateId)
              )

              if (!matchedSeatType) {
                return null
              }

              const matchedRate = (matchedSeatType.rates ?? []).find(
                (rate) => rate.id === rateId
              )
              const rateTypePrice = getRateTypePrice(
                matchedRate?.rateTypes?.[0]
              )

              if (!rateTypePrice?.hasPrice) {
                return null
              }

              return {
                price: rateTypePrice.price,
                compareAtPrice: rateTypePrice.compareAtPrice
              }
            })
            .filter(
              (
                item
              ): item is {
                price: number
                compareAtPrice: number | null
              } => item !== null
            )

          // Day-tab pricing should show the first available matching rate,
          // not require all rates to be available in the same schedule.
          if (pricesForMatchedRates.length === 0) {
            return null
          }

          return pricesForMatchedRates.reduce((lowest, current) =>
            current.price < lowest.price ? current : lowest
          )
        })
        .filter(
          (
            item
          ): item is {
            price: number
            compareAtPrice: number | null
          } => item !== null
        )

      if (packageSchedulePrices.length === 0) {
        return null
      }

      return packageSchedulePrices.reduce((lowest, current) =>
        current.price < lowest.price ? current : lowest
      )
    },
    []
  )

  return {
    getEffectivePrice,
    getCompareAtPrice,
    isSoldOut,
    getLowestPrice,
    lowestAvailablePrice,
    lowestAvailablePriceFromRates
  }
}

export type UseBookingSupercarScheduleReturn = ReturnType<
  typeof useBookingSupercarSchedule
>
