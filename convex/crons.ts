import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval("requeue stuck loan events", { minutes: 10 }, internal.automation.requeueStuckEvents);

export default crons;
