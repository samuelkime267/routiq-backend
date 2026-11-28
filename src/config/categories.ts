/**
 * Canonical product categories.
 *
 * Vendors select from this fixed list instead of typing a free-form category,
 * so the marketplace taxonomy stays consistent and two vendors cannot create
 * near-duplicate shelves ("Phones" vs "Phone & Accessories"). The public
 * category pages still aggregate by the stored label, so existing rows keep
 * working.
 */
export const PRODUCT_CATEGORIES = [
  "Fashion & Apparel",
  "Electronics",
  "Groceries",
  "Beauty & Personal Care",
  "Home & Living",
  "Phones & Accessories",
  "Health & Wellness",
  "Baby & Kids",
  "Sports & Outdoor",
  "Books & Stationery",
  "Automotive",
  "Pet Supplies",
] as const;

export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number];

export function isProductCategory(value: string): value is ProductCategory {
  return (PRODUCT_CATEGORIES as readonly string[]).includes(value);
}
