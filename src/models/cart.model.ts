import mongoose, { HydratedDocument, InferSchemaType } from "mongoose";

/**
 * A signed-in customer's cart.
 *
 * The guest cart lives in the browser; this collection is the durable copy that
 * survives devices and sessions. Only product ids and quantities are stored,
 * because prices and availability must always be re-read from the catalogue.
 */
export const MAX_CART_LINES = 60;
export const MAX_CART_QUANTITY = 99;

const cartItemSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      max: MAX_CART_QUANTITY,
    },
  },
  { _id: false },
);

const cartSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
      index: true,
    },
    items: { type: [cartItemSchema], default: [] },
  },
  { timestamps: true },
);

export type CartType = InferSchemaType<typeof cartSchema>;

const Cart = mongoose.model("Cart", cartSchema);

export default Cart;
export type CartDocument = HydratedDocument<CartType>;
