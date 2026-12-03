'use client'

import type { UseMutationResult } from '@tanstack/react-query'
import { useQueryClient } from '@tanstack/react-query'
import { ROUTES } from '../../config/routes'
import { logger } from '../../core/logger/logger'
import { useAnalyticsEcommerceEvent } from '../../features/analytics'
import type { ApiCartResponse } from '../../io'
import { ApiCartResponseSchema, RocketRezProductType } from '../../io'
import type {
  CartState,
  RocketRezCart,
  RocketRezLineItem
} from '../../io/types'
import { CartKeyHelpers } from '../../utils/cart-key'
import { getCartLineItemReadMetadataKey } from '../../utils/get-cart-line-item-metadata-key'
import { getMetadataKeyToRemove } from '../../utils/remove-cart-line-item-metadata'
import { LOG_NAMESPACE } from './config'
import { CART_QUERY_KEY } from './keys'
import { cartRepository, initialCartState } from './repository'
import { useCartMutation } from './use-cart-mutation'
import { computeContents } from './utils'

export type UseCartRemoveLineItemInput = {
  lineItem: RocketRezLineItem
}

const removeInsuranceIfNeeded = async (
  cart: RocketRezCart,
  metadataList: CartState['metadata'],
  chooseOnDriveDay: boolean,
  removeLineItemMutation: (
    input: UseCartRemoveLineItemInput
  ) => Promise<ApiCartResponse>
): Promise<void> => {
  const contents = computeContents(cart, metadataList, chooseOnDriveDay)

  const shouldRemoveNoCars = !contents.hasCars && contents.hasInsurance
  const shouldRemoveQuantityMismatch =
    contents.hasCars &&
    contents.hasInsurance &&
    !contents.insuranceQuantityMatchesInsuranceSessions

  const shouldRemoveInsurance =
    shouldRemoveNoCars || shouldRemoveQuantityMismatch

  if (!shouldRemoveInsurance) {
    return
  }

  const remainingLineItems = cart.lineItems ?? []
  const insuranceLineItems = remainingLineItems.filter(
    (lineItem: RocketRezLineItem) => {
      const key = getCartLineItemReadMetadataKey({ lineItem })
      const metadata = metadataList.find((m) => m.key === key)
      return metadata?.type === 'insurance'
    }
  )

  if (insuranceLineItems.length === 0) {
    return
  }

  const reason = shouldRemoveNoCars ? 'no cars in cart' : 'quantity mismatch'
  logger.info(
    {
      insuranceLineItemsCount: insuranceLineItems.length,
      reason,
      hasCars: contents.hasCars,
      hasInsurance: contents.hasInsurance,
      insuranceQuantityMatchesInsuranceSessions:
        contents.insuranceQuantityMatchesInsuranceSessions
    },
    `${LOG_NAMESPACE}: removeInsuranceIfNeeded — removing insurance items`
  )

  for (const lineItem of insuranceLineItems) {
    try {
      await removeLineItemMutation({ lineItem })
      logger.debug(
        { lineItemId: lineItem.id },
        `${LOG_NAMESPACE}: removeInsuranceIfNeeded — removed insurance line item`
      )
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('operation already in progress')
      ) {
        logger.debug(
          { lineItem },
          `${LOG_NAMESPACE}: removeInsuranceIfNeeded — insurance item already being removed`
        )
        continue
      }
      logger.error(
        { error, lineItem },
        `${LOG_NAMESPACE}: removeInsuranceIfNeeded — failed to remove insurance line item`
      )
    }
  }

  logger.info(
    {
      removedCount: insuranceLineItems.length,
      reason,
      finalCartItems: cart.lineItems?.length ?? 0
    },
    `${LOG_NAMESPACE}: removeInsuranceIfNeeded — complete`
  )
}

export const useCartRemoveLineItem = (): UseMutationResult<
  ApiCartResponse,
  Error,
  UseCartRemoveLineItemInput
> => {
  const qc = useQueryClient()
  const analytics = useAnalyticsEcommerceEvent()

  type MutationFunction = (
    input: UseCartRemoveLineItemInput
  ) => Promise<ApiCartResponse>
  const mutationRef: { mutateAsync: MutationFunction | null } = {
    mutateAsync: null
  }

  const mutation = useCartMutation<UseCartRemoveLineItemInput>({
    endpoint: (input) =>
      `${ROUTES.API.CART.REMOVE}?lineItemId=${input.lineItem.id}`,
    method: 'DELETE',
    requireCartKey: true,
    onSuccessExtra: async (data, input) => {
      logger.info(
        { data, input },
        `${LOG_NAMESPACE}: mutation.onSuccess [removeLineItem]`
      )

      const current =
        qc.getQueryData<CartState>(CART_QUERY_KEY) ?? initialCartState
      const removedItemKey = getCartLineItemReadMetadataKey({
        lineItem: input.lineItem
      })
      const removedItemMeta = current.metadata.find(
        (m) => m.key === removedItemKey
      )
      const metadataKeyToRemove = getMetadataKeyToRemove(
        data.cart,
        input.lineItem
      )

      if (metadataKeyToRemove) {
        const next = {
          ...current,
          metadata: current.metadata.filter(
            (m) => m.key !== metadataKeyToRemove
          )
        }
        qc.setQueryData<CartState>(CART_QUERY_KEY, next)
        cartRepository.write(next)
      }

      analytics.trackRemoveFromCart(data.cart, input.lineItem, current.metadata)

      if (mutationRef.mutateAsync) {
        let latestCart = data.cart
        if (
          removedItemMeta?.isMulticar &&
          input.lineItem.price > 0 &&
          input.lineItem.scheduleId != null
        ) {
          const stateBeforeSiblings =
            qc.getQueryData<CartState>(CART_QUERY_KEY) ?? initialCartState
          const hasOtherPricedPackageOnSchedule = (
            latestCart.lineItems ?? []
          ).some((li) => {
            if (
              li.id === input.lineItem.id ||
              li.productId !== input.lineItem.productId ||
              li.scheduleId !== input.lineItem.scheduleId ||
              li.price <= 0
            ) {
              return false
            }
            const liKey = getCartLineItemReadMetadataKey({ lineItem: li })
            const liMeta = stateBeforeSiblings.metadata.find(
              (m) => m.key === liKey
            )
            return Boolean(liMeta?.isMulticar)
          })

          if (!hasOtherPricedPackageOnSchedule) {
            const siblingComponentItems = (latestCart.lineItems ?? []).filter(
              (li) =>
                li.id !== input.lineItem.id &&
                li.type === RocketRezProductType.EVENT &&
                li.productId === input.lineItem.productId &&
                li.scheduleId === input.lineItem.scheduleId &&
                li.price === 0
            )

            let activeCartKey = stateBeforeSiblings.cartKey ?? null
            let activeTokenExpiry = stateBeforeSiblings.tokenExpiry ?? null
            let updatedMetadata = [...stateBeforeSiblings.metadata]

            for (const siblingItem of siblingComponentItems) {
              if (!activeCartKey) {
                break
              }
              try {
                const res = await fetch(
                  `${ROUTES.API.CART.REMOVE}?lineItemId=${siblingItem.id}`,
                  {
                    method: 'DELETE',
                    headers: { 'x-cart-key': activeCartKey }
                  }
                )
                if (!res.ok) {
                  logger.error(
                    { status: res.status, siblingItem },
                    `${LOG_NAMESPACE}: removeLineItem — failed to remove package sibling item`
                  )
                  continue
                }
                const json: unknown = await res.json()
                const parsed = ApiCartResponseSchema.safeParse(json)
                if (!parsed.success || parsed.data.status !== 'success') {
                  logger.error(
                    { siblingItem },
                    `${LOG_NAMESPACE}: removeLineItem — invalid response removing package sibling item`
                  )
                  continue
                }
                latestCart = parsed.data.data.cart
                const keyInfo = CartKeyHelpers.fromApiResponse(parsed.data.data)
                if (keyInfo && parsed.data.data.cartToken) {
                  activeCartKey = keyInfo.cartKey
                  activeTokenExpiry = keyInfo.tokenExpiry
                }
                const siblingMetaKey = getMetadataKeyToRemove(
                  latestCart,
                  siblingItem
                )
                if (siblingMetaKey) {
                  updatedMetadata = updatedMetadata.filter(
                    (m) => m.key !== siblingMetaKey
                  )
                }
              } catch (siblingError) {
                logger.error(
                  { siblingError, siblingItem },
                  `${LOG_NAMESPACE}: removeLineItem — failed to remove package sibling item`
                )
              }
            }

            const latestState =
              qc.getQueryData<CartState>(CART_QUERY_KEY) ?? initialCartState
            const nextState: CartState = {
              ...latestState,
              cartKey: activeCartKey,
              tokenExpiry: activeTokenExpiry,
              cartData: latestCart,
              metadata: updatedMetadata
            }
            qc.setQueryData<CartState>(CART_QUERY_KEY, nextState)
            cartRepository.write(nextState)
          }
        }

        const state =
          qc.getQueryData<CartState>(CART_QUERY_KEY) ?? initialCartState
        await removeInsuranceIfNeeded(
          latestCart,
          state.metadata,
          state.chooseOnDriveDay,
          mutationRef.mutateAsync
        )
      }

      logger.info(
        { data, input },
        `${LOG_NAMESPACE}: mutation.onSuccess [removeLineItem] — complete`
      )
    },
    onError: (error, input) => {
      logger.error(
        { error, input },
        `${LOG_NAMESPACE}: mutation.onError [removeLineItem]`
      )
    }
  })

  mutationRef.mutateAsync = mutation.mutateAsync

  return mutation
}
