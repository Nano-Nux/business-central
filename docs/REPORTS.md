# Report figures

The backend and the mobile offline mode calculate reports with the same rules.
Reports need the `reports.read` permission.

| Figure | Meaning |
|---|---|
| Net sales | Goods and services after discounts, without tax and without delivery fees |
| Tax | Tax charged on those sales. It is owed to the tax office, so it is not profit |
| Refunds | Money given back for goods and services, without its share of tax. Refunded delivery fees do not count |
| Cost of goods sold | First-in first-out cost of the goods sold, less the cost of goods returned to stock |
| Gross profit | Net sales − refunds − cost of goods sold |

- A sale counts on the day it was made, also when it was made offline and sent later.
- A refund and a stock return count on the day they happened, even for an older sale.
- A day is a calendar day in the shop's time zone. Fully offline devices use the time
  zone of the device.
- Draft and cancelled orders do not count.
- Top products use the same rules for each product, so refunds and returned stock lower
  the profit of the product they belong to.
- A repair deposit that was given back in full was never a sale.

Example: a customer buys goods for 100 with 10% tax and pays 110. The goods cost 60.
Net sales are 100, tax is 10, and gross profit is 40. If half is refunded (55), refunds
are 50 and gross profit is −10 until the goods are put back into stock.
