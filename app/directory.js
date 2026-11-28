"use strict";

/** Fictional customer directory: what the console looks up by the caller's number. */
const CUSTOMERS = {
  "+15550104412": { id: "C-1042", name: "Maya Chen", tier: "Gold", customerSince: "2021", openOrders: 2 },
  "+15550109917": { id: "C-2210", name: "Daniel Novak", tier: "Standard", customerSince: "2024", openOrders: 0 },
  "+15550107731": { id: "C-0817", name: "Sofia Marin", tier: "Platinum", customerSince: "2019", openOrders: 1 },
};

const QUEUES = [
  { id: "orders", name: "Orders & Returns" },
  { id: "billing", name: "Billing" },
];

const lookup = (number) => CUSTOMERS[number] || null;

module.exports = { CUSTOMERS, QUEUES, lookup };
