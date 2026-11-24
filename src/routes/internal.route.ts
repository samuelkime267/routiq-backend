import { Router } from "express";
import { sweepEscrowJob } from "@/controllers/internal/sweepEscrowJob";

const internalRouter = Router();

// Scheduled work authenticated by a shared secret header, not a user session.
internalRouter.post("/jobs/escrow-sweep", sweepEscrowJob);

export default internalRouter;
