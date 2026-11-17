import { body, param } from "express-validator";
import { DayOfWeek, HolidayType, ShiftType } from "../types";

export const createOrganizationValidation = [
  body("companyName")
    .trim()
    .notEmpty()
    .withMessage("Company name is required")
    .isLength({ min: 2, max: 255 })
    .withMessage("Company name must be 2-255 characters"),

  body("legalCompanyName")
    // Left blank is fine: "" or null means "not set", not an invalid value.
    .optional({ values: "falsy" })
    .trim()
    .isLength({ max: 255 })
    .withMessage("Legal company name must be at most 255 characters"),

  body("websiteUrl")
    // Left blank is fine: "" or null means "not set", not an invalid value.
    .optional({ values: "falsy" })
    .trim()
    .isURL()
    .withMessage("Website URL must be a valid URL"),

  body("gstNumber")
    // Left blank is fine: "" or null means "not set", not an invalid value.
    .optional({ values: "falsy" })
    .trim()
    .isLength({ max: 50 })
    .withMessage("GST number must be at most 50 characters"),

  body("vatNumber")
    // Left blank is fine: "" or null means "not set", not an invalid value.
    .optional({ values: "falsy" })
    .trim()
    .isLength({ max: 50 })
    .withMessage("VAT number must be at most 50 characters"),

  body("businessAddress")
    .trim()
    .notEmpty()
    .withMessage("Business address is required")
    .isLength({ max: 2000 })
    .withMessage("Business address must be at most 2000 characters"),
];

export const updateOrganizationValidation = [
  body("companyName")
    .optional()
    .trim()
    .notEmpty()
    .withMessage("Company name cannot be empty")
    .isLength({ min: 2, max: 255 })
    .withMessage("Company name must be 2-255 characters"),

  body("legalCompanyName")
    // Left blank is fine: "" or null means "not set", not an invalid value.
    .optional({ values: "falsy" })
    .trim()
    .isLength({ max: 255 })
    .withMessage("Legal company name must be at most 255 characters"),

  body("websiteUrl")
    // Left blank is fine: "" or null means "not set", not an invalid value.
    .optional({ values: "falsy" })
    .trim()
    .isURL()
    .withMessage("Website URL must be a valid URL"),

  body("gstNumber")
    // Left blank is fine: "" or null means "not set", not an invalid value.
    .optional({ values: "falsy" })
    .trim()
    .isLength({ max: 50 })
    .withMessage("GST number must be at most 50 characters"),

  body("vatNumber")
    // Left blank is fine: "" or null means "not set", not an invalid value.
    .optional({ values: "falsy" })
    .trim()
    .isLength({ max: 50 })
    .withMessage("VAT number must be at most 50 characters"),

  body("businessAddress")
    .optional()
    .trim()
    .notEmpty()
    .withMessage("Business address cannot be empty")
    .isLength({ max: 2000 })
    .withMessage("Business address must be at most 2000 characters"),
  body("timezone")
    .optional()
    .custom((value) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: value });
        return true;
      } catch {
        throw new Error("Timezone is not valid");
      }
    }),

  body("dateFormat")
    .optional()
    .isIn(["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"])
    .withMessage("Date format is not valid"),

  body("timeFormat")
    .optional()
    .isIn(["12h", "24h"])
    .withMessage("Time format is not valid"),

  body("currency")
    .optional()
    .matches(/^[A-Z]{3}$/)
    .withMessage("Currency must be a 3-letter code"),
];

export const upsertScheduleValidation = [
  body("shiftType")
    .notEmpty()
    .withMessage("Shift type is required")
    .isIn(Object.values(ShiftType))
    .withMessage(
      `Shift type must be one of: ${Object.values(ShiftType).join(", ")}`,
    ),

  body("startTime")
    .notEmpty()
    .withMessage("Start time is required")
    .matches(/^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/)
    .withMessage("Start time must be in HH:MM or HH:MM:SS format"),

  body("endTime")
    .notEmpty()
    .withMessage("End time is required")
    .matches(/^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/)
    .withMessage("End time must be in HH:MM or HH:MM:SS format")
    .custom((endTime, { req }) => {
      if (req.body.startTime && endTime <= req.body.startTime) {
        throw new Error("End time must be after start time");
      }
      return true;
    }),

  body("nonWorkingDays")
    .optional()
    .isArray()
    .withMessage("Non-working days must be an array"),

  body("nonWorkingDays.*")
    .optional()
    .isIn(Object.values(DayOfWeek))
    .withMessage(`Day must be one of: ${Object.values(DayOfWeek).join(", ")}`),
];

export const updateWorkingDaysValidation = [
  body("days")
    .isArray({ min: 7, max: 7 })
    .withMessage("Exactly 7 working days are required"),

  body("days.*.dayOfWeek")
    .isIn(Object.values(DayOfWeek))
    .withMessage(
      `Day of week must be one of: ${Object.values(DayOfWeek).join(", ")}`,
    ),

  body("days.*.isWorkingDay")
    .isBoolean()
    .withMessage("isWorkingDay must be a boolean"),
];

export const createHolidayValidation = [
  body("name")
    .trim()
    .notEmpty()
    .withMessage("Holiday name is required")
    .isLength({ max: 255 })
    .withMessage("Holiday name must be at most 255 characters"),

  body("holidayDate")
    .notEmpty()
    .withMessage("Holiday date is required")
    .isISO8601()
    .withMessage("Holiday date must be a valid date"),

  body("holidayType")
    .notEmpty()
    .withMessage("Holiday type is required")
    .isIn(Object.values(HolidayType))
    .withMessage(
      `Holiday type must be one of: ${Object.values(HolidayType).join(", ")}`,
    ),

  body("description")
    .optional()
    .trim()
    .isLength({ max: 2000 })
    .withMessage("Description must be at most 2000 characters"),
];

export const updateHolidayValidation = [
  body("name")
    .optional()
    .trim()
    .notEmpty()
    .withMessage("Holiday name cannot be empty")
    .isLength({ max: 255 })
    .withMessage("Holiday name must be at most 255 characters"),

  body("holidayDate")
    .optional()
    .isISO8601()
    .withMessage("Holiday date must be a valid date"),

  body("holidayType")
    .optional()
    .isIn(Object.values(HolidayType))
    .withMessage(
      `Holiday type must be one of: ${Object.values(HolidayType).join(", ")}`,
    ),

  body("description")
    .optional()
    .trim()
    .isLength({ max: 2000 })
    .withMessage("Description must be at most 2000 characters"),
];

export const holidayIdParam = [
  param("id")
    .notEmpty()
    .withMessage("Holiday ID is required")
    .isUUID()
    .withMessage("Invalid holiday ID"),
];
