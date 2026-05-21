import pino from "pino";
import { config } from "../config";

export const logger = pino({
  level: config.logLevel,
  transport:
    config.env === "production"
      ? undefined
      : { target: "pino-pretty", options: { colorize: true, translateTime: "SYS:HH:MM:ss" } },
});
