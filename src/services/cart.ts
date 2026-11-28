import Cart, {
  MAX_CART_LINES,
  MAX_CART_QUANTITY,
  type CartDocument,
} from "@/models/cart.model";
import Product from "@/models/product.model";
import {
  PUBLIC_PRODUCT_POPULATE,
  publicProductMatch,
  resolvePublicScope,
  toPublicProduct,
  type PublicProduct,
} from "@/services/marketplace/visibility";

/**
 * Durable carts for signed-in customers.
 *
 * The API stores ids and quantities only. Every read re-resolves the public
 * catalogue, so a product that was unpublished, moderated away or whose store
 * was suspended simply disappears from the cart instead of being sold from a
 * stale snapshot.
 */

export interface CartLineInput {
  productId: string;
  quantity: number;
}

export interface CartLineView {
  product: PublicProduct;
  quantity: number;
}

export interface CartView {
  items: CartLineView[];
  updatedAt: string | null;
}

function sanitiseLines(lines: CartLineInput[]): CartLineInput[] {
  const merged = new Map<string, number>();

  for (const line of lines) {
    const productId = String(line.productId ?? "").trim();

    if (!/^[a-f\d]{24}$/i.test(productId)) continue;

    const quantity = Math.trunc(Number(line.quantity));

    if (!Number.isFinite(quantity) || quantity < 1) continue;

    const next = (merged.get(productId) ?? 0) + quantity;

    merged.set(productId, Math.min(MAX_CART_QUANTITY, next));
  }

  return [...merged.entries()]
    .slice(0, MAX_CART_LINES)
    .map(([productId, quantity]) => ({ productId, quantity }));
}

async function hydrate(
  lines: Array<{ productId: string; quantity: number }>,
): Promise<CartLineView[]> {
  if (!lines.length) return [];

  const scope = await resolvePublicScope();

  if (!scope.storeIds.length) return [];

  const products = await Product.find(
    publicProductMatch(scope, {
      _id: { $in: lines.map((line) => line.productId) },
    }),
  )
    .populate([...PUBLIC_PRODUCT_POPULATE])
    .lean();

  const byId = new Map(
    products.map((product) => [String(product._id), toPublicProduct(product)]),
  );

  return lines.flatMap((line) => {
    const product = byId.get(line.productId);

    return product ? [{ product, quantity: line.quantity }] : [];
  });
}

function toView(cart: CartDocument | null, items: CartLineView[]): CartView {
  return {
    items,
    updatedAt: cart?.updatedAt ? cart.updatedAt.toISOString() : null,
  };
}

export async function getCustomerCart(customerId: string): Promise<CartView> {
  const cart = await Cart.findOne({ user: customerId });
  const stored = (cart?.items ?? []).map((item) => ({
    productId: String(item.product),
    quantity: item.quantity,
  }));

  const items = await hydrate(stored);

  // Prune lines that are no longer publicly sellable so the stored cart does
  // not grow forever with dead products.
  if (cart && items.length !== stored.length) {
    cart.set(
      "items",
      items.map((item) => ({
        product: item.product._id,
        quantity: item.quantity,
      })),
    );
    await cart.save();
  }

  return toView(cart, items);
}

export async function replaceCustomerCart(
  customerId: string,
  lines: CartLineInput[],
): Promise<CartView> {
  const clean = sanitiseLines(lines);
  const items = await hydrate(clean);

  const cart =
    (await Cart.findOne({ user: customerId })) ??
    new Cart({ user: customerId, items: [] });

  cart.set(
    "items",
    items.map((item) => ({
      product: item.product._id,
      quantity: item.quantity,
    })),
  );

  await cart.save();

  return toView(cart, items);
}

/**
 * Merges the browser's guest cart into the account cart at sign-in. Quantities
 * add up, so adding two items as a guest and one more on another device keeps
 * all three.
 */
export async function mergeCustomerCart(
  customerId: string,
  lines: CartLineInput[],
): Promise<CartView> {
  const cart = await Cart.findOne({ user: customerId });
  const existing = (cart?.items ?? []).map((item) => ({
    productId: String(item.product),
    quantity: item.quantity,
  }));

  const incoming = sanitiseLines(lines);

  return replaceCustomerCart(customerId, [...existing, ...incoming]);
}
