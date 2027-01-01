import checkout1280 from '../assets/sample/frame-checkout-1280.webp'
import checkout390 from '../assets/sample/frame-checkout-390.webp'
import delivery1280 from '../assets/sample/frame-delivery-1280.webp'
import delivery390 from '../assets/sample/frame-delivery-390.webp'
import giftCards1280 from '../assets/sample/frame-gift-cards-1280.webp'
import giftCards390 from '../assets/sample/frame-gift-cards-390.webp'
import home1280 from '../assets/sample/frame-home-1280.webp'
import home390 from '../assets/sample/frame-home-390.webp'
import type { SampleShot } from './sample-run'

const FRAMES: Record<string, string> = {
  'home-390': home390,
  'home-1280': home1280,
  'checkout-390': checkout390,
  'checkout-1280': checkout1280,
  'delivery-390': delivery390,
  'delivery-1280': delivery1280,
  'gift-cards-390': giftCards390,
  'gift-cards-1280': giftCards1280,
}

/** The small picture of a shot on the film strip. */
export const frameOf = (shot: SampleShot): string => FRAMES[`${shot.name}-${shot.viewport}`]
