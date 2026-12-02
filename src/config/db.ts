import mongoose from "mongoose";
import { MONGO_URL } from "../config/env";
import { createLogger } from "@/lib/logger";

const log = createLogger("db");

export const connectDb = async (cb: () => void) => {
  try {
    await mongoose.connect(MONGO_URL);
    log.info("MongoDB connected", {
      database: mongoose.connection.name,
      host: mongoose.connection.host,
    });
    cb();
  } catch (error) {
    log.error("MongoDB connection failed", { err: error });
  }
};
