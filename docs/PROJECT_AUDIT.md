# Project audit

Date: 24 December 2026. Branch: `dec-update`, including the uncommitted Storage fix.

> **Update, 24 December 2026:** all findings were worked on after this check. Each one has a "Result" line. The descriptions, links and "Suggested fix" lines show the state **before** the fixes, so line numbers may have moved. Nothing is active on the live server until the new version is deployed.

## Short summary

I checked the backend, the portal, the admin website and the mobile app. I found **46 problems**: 6 critical, 14 high, 20 medium and 6 low.

The most important ones:

- **Staff can become the owner.** A staff account can give itself the owner role and lock the real owner out (C2).
- **Taxed sales fail.** With 5% tax and three different products, 10 of 12 test sales failed (C3).
- **Lists stop at 10.** The POS and many other screens show only 10 items, even if you have 50 (C4).
- **Barcode scanning fails** every time while online (C6).
- **Offline sales can be lost.** One bad item blocks all the others, and the screen then offers to delete them all (C5).
- **Database safety.** With the database user from your setup guide, login does not work. Please check which user the live server has (C1).
- **Online backups do not work.** Please make sure you have another backup (H1).

Good news: selling the last item five times at once never made stock negative, sending the same sale twice did not charge twice, suspended merchants are blocked, and I found no mistake in the shop logic of the new Storage fix. That fix still needs the "only 10 items" correction (C4).

**How sure am I?** "Confirmed (tested)" means I made it happen on a private test copy. "Confirmed (code)" means I followed the code from start to end but did not run it. "Needs checking" means I could not prove it. For findings that join the server with a website or the mobile app, I tested the server part and read the code of the other part (for example the "Remove data" button in C5).

## All findings

| ID | Severity | Project | Area | Problem | Status |
|---|---|---|---|---|---|
| C1 | Critical | Backend | Database | Login and many pages fail when the database user is the one the setup guide creates | Fixed |
| C2 | Critical | Backend | Permissions | Any staff member can make themselves the owner | Fixed |
| C3 | Critical | Backend | Money and tax | Sales with tax and two or more different products often fail | Fixed |
| C4 | Critical | Portal and backend | Lists | Many screens silently show only 10 items | Fixed |
| C5 | Critical | Backend and portal | Offline sync | One bad offline item blocks all the others, and good sales can then be deleted | Fixed |
| C6 | Critical | Backend | Barcodes | Barcode scanning at checkout fails every time | Fixed |
| H1 | High | Backend | Backups | Online backups can never work: their table does not exist | Fixed |
| H2 | High | Backend | Offline sync | A device can miss a change for ever | Fixed |
| H3 | High | Portal and backend | Offline sales | Offline card and QR sales are always refused later | Fixed |
| H4 | High | Backend | Offline sales | Offline sales get the date of the sync, not the date of the sale | Fixed |
| H5 | High | Backend | Transactions | Editing a refunded sale erases the refund | Fixed |
| H6 | High | Backend and mobile | Reports | Profit reports count tax as profit | Fixed |
| H7 | High | Backend and mobile | Reports and time | Daily reports use UTC days, not the shop's day | Fixed |
| H8 | High | Backend | Permissions | Staff can read profit and cost through the API | Fixed |
| H9 | High | Backend | Permissions | Staff can change shop settings, such as tax, through the sync route | Fixed |
| H10 | High | Backend | Shop separation | Staff in shop A can see and take payment for repairs in shop B | Fixed |
| H11 | High | Backend | Refunds | Any staff member can refund, and refunded goods do not go back into stock | Fixed |
| H12 | High | Portal | Checkout | The next customer can be charged the last customer's delivery fee | Fixed |
| H13 | High | Backend | Discounts | A manual discount larger than the first product fails | Fixed |
| H14 | High | Backend and portal | Sign-in security | Sign-out, password change and login lock do not fully work | Fixed |
| M1 | Medium | Portal | Sign-in | Two open tabs can sign the user out | Fixed |
| M2 | Medium | Portal and admin | Accounts | Managers can be created but cannot sign in to the portal | Fixed |
| M3 | Medium | Admin | Accounts | Admin cannot create staff | Fixed |
| M4 | Medium | Backend | Repairs | A repair stays "Paid" after a new part is added | Fixed |
| M5 | Medium | Backend and mobile | Repairs | A repair becomes "Completed" as soon as it is paid | Fixed |
| M6 | Medium | Backend | Repairs | Deleting a repair or service order always fails | Fixed |
| M7 | Medium | Backend and mobile | Customers | The same customer is created again and again | Fixed |
| M8 | Medium | Backend and portal | Invoices | Invoices mix all shops and can say "Paid" when money is owed | Fixed |
| M9 | Medium | Backend | Shop separation | Some other lists ignore the selected shop | Fixed |
| M10 | Medium | Backend | Prices | A merchant can have two default price lists | Fixed |
| M11 | Medium | Backend | Money | Changing the merchant currency only changes the label | Fixed |
| M12 | Medium | Backend | Plans | A merchant can change their own paid plan | Fixed |
| M13 | Medium | Backend | Stock | When several people sell the last item, they see a server error | Fixed |
| M14 | Medium | Backend | Security | Technical database errors are shown to users | Fixed |
| M15 | Medium | Backend | Telegram | Telegram orders do not charge tax | Fixed |
| M16 | Medium | Backend | Telegram | Telegram order numbers can repeat | Fixed |
| M17 | Medium | Backend | Speed | Important indexes are missing and lists load everything | Fixed |
| M18 | Medium | Backend | Database | Some tables do not have the full safety lock | Fixed |
| M19 | Medium | Backend | Security | All users may share one login limit | Fixed |
| M20 | Medium | Admin | Usability | Admin forms are easy to misuse | Fixed |
| L1 | Low | Backend | Database | Duplicate indexes and duplicate links | Fixed |
| L2 | Low | Backend | Database | Old request keys are never cleaned | Fixed |
| L3 | Low | Backend | Features | A free sale is not possible | Fixed |
| L4 | Low | Backend | Sync | An unused offline repair route is broken | Fixed |
| L5 | Low | Backend and mobile | Features | Unused code | Listed, owner decides |
| L6 | Low | Backend | Promotions | A promotion saved without a minimum amount gives a server error | Fixed |

## Details

### Critical

#### C1. Login and many pages fail when the database user is the one the setup guide creates

The database has a safety lock (row-level security) that keeps each merchant's data apart. With the database user created by `deploy/setup-vps.sh`, that lock breaks the app. Login ran for about 6 seconds and then failed with an error. With a valid login token, shops, products, categories, price lists, locations, payment types, customers and the POS catalogue came back **empty or as an error, although the data existed**. There are two causes: (1) a permission rule on the staff table asks a function, and that function reads the same table, so it goes round in circles; (2) about 40 queries set "who is asking" inside the same query that reads the data, which is too late.

**What this means for the live server:** it is either broken, or it connects with an all-powerful user. In the second case the app works, but the safety lock protects nothing. I did not connect to the live server, so I do not know which one is true.

- **Result (24 December 2026):** Row-level security now works for a database user without administrator rights, and every query sets the tenant first. The live server still has to be switched, see the steps in deploy/README.md.
- **Status:** Confirmed (tested)
- **Evidence:** [migrations.go:33](../business-central-backend/internal/database/migrations.go#L33), [migrations.go:87](../business-central-backend/internal/database/migrations.go#L87), [schema.sql:7048](../business-central-backend/schema.sql#L7048), [schema.sql:6999](../business-central-backend/schema.sql#L6999), [setup-vps.sh:227](../deploy/setup-vps.sh#L227), [repository.go:117](../business-central-backend/internal/operations/adapters/outbound/postgres/repository.go#L117), [repository.go:139](../business-central-backend/internal/catalog/adapters/outbound/postgres/repository.go#L139), [repository.go:55](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L55), [repository.go:65](../business-central-backend/internal/services/adapters/outbound/postgres/repository.go#L65)
- **Who is affected:** Every merchant, if the live server uses the documented user.
- **Suggested fix:** First check which database user the live server uses. Fix the circular rule, then set the context in its own step at the start of a transaction (the reports code already does this). Add an automatic test that runs as the documented user.
- **Size:** Large
- **Data change needed:** Yes, a small rule change. No change to business data.

#### C2. Any staff member can make themselves the owner

Staff may edit their own profile. The same request also accepts a new role and a new shop, and the server does not check them. In my test a normal staff account gave itself the owner role, then changed the real owner's password. The real owner could no longer sign in. The portal does not show this option, but anyone with basic technical skill can send the request.

- **Result (24 December 2026):** Only an owner can give the owner role, and nobody can give rights they do not have.
- **Status:** Confirmed (tested)
- **Evidence:** [handler.go:577](../business-central-backend/internal/auth/adapters/inbound/http/handler.go#L577), [handler.go:579](../business-central-backend/internal/auth/adapters/inbound/http/handler.go#L579)
- **Who is affected:** Every merchant that has staff.
- **Suggested fix:** When people edit themselves, accept only name, phone and password (the mobile app's offline mode already does this in `local_portal_staff.dart`). Refuse role, shop, email and active status.
- **Size:** Small
- **Data change needed:** No. But check that no staff account already has the owner role.

#### C3. Sales with tax and two or more different products often fail

The server rounds tax once for the whole order and again for each line. When the two results differ by one cent, the database refuses the sale with a server error. In my test with 5% tax, **10 of 12 sales with three different products failed**, and 5 of 12 with two products. Sales with one product always worked.

- **Result (24 December 2026):** Discount and tax are divided over the lines so that they always add up exactly.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:715](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L715), [repository.go:766](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L766), [schema.sql:4531](../business-central-backend/schema.sql#L4531)
- **Who is affected:** Every shop that charges tax.
- **Suggested fix:** Share the order tax between the lines and give the last line the leftover cent. The mobile offline code already does this.
- **Size:** Small
- **Data change needed:** No

#### C4. Many screens silently show only 10 items

The portal asks for 200 or 500 items. The server allows at most 100, but instead of giving 100 it gives **10**, with no warning. Example: a shop with 50 products sees only 10 in the POS, and the cashier cannot find the other 40. The same happens on categories, brands, price lists, customers, repair parts, stock history and serial-number lists. I tested this with 25 products: the server returned 10. The recent Storage fix is correct in its shop logic, but its new requests still use 500 and 200, so they hit this problem too.

- **Result (24 December 2026):** Screens that need the whole list now read every page.
- **Status:** Confirmed (tested)
- **Evidence:** [list_query.go:34](../business-central-backend/internal/app/list_query.go#L34), [list_query.go:90](../business-central-backend/internal/app/list_query.go#L90), [pos-page.tsx:75](../business-central-portal/components/pos-page.tsx#L75), [operations-pages.tsx:45](../business-central-portal/components/operations-pages.tsx#L45), [operations-pages.tsx:300](../business-central-portal/components/operations-pages.tsx#L300), [serialized-receipt-dialog.tsx:27](../business-central-portal/components/serialized-receipt-dialog.tsx#L27), [repairs-page.tsx:1473](../business-central-portal/components/repairs-page.tsx#L1473), [pricing-page.tsx:37](../business-central-portal/components/pricing-page.tsx#L37), [customer-delivery-pages.tsx:32](../business-central-portal/components/customer-delivery-pages.tsx#L32)
- **Who is affected:** Every merchant with more than 10 products, categories, customers and so on.
- **Suggested fix:** On the server, turn anything above 100 into 100, not 10. In the portal, use the existing "load all pages" option (`allPages`) for these lists, or add search.
- **Size:** Small for the server, medium for the portal
- **Data change needed:** No

#### C5. One bad offline item blocks all the others, and good sales can then be deleted

The portal sends waiting offline work in one group. If one item causes a server error, the server cancels the whole group. Example: a cashier saves 9 good cash sales and 1 sale with the tax problem (C3). All 10 fail. After 5 tries all 10 are marked as failed, and the screen offers "Remove data". Pressing it deletes the 9 good sales too. While this goes on, the device also stops receiving new data.

- **Result (24 December 2026):** Each offline item is answered on its own. The button that deleted everything is gone.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:396](../business-central-backend/internal/synchronization/adapters/outbound/postgres/repository.go#L396), [portal-sync.ts:424](../business-central-portal/lib/portal-sync.ts#L424), [portal-sync.ts:21](../business-central-portal/lib/portal-sync.ts#L21), [offline.tsx:238](../business-central-portal/lib/offline.tsx#L238), [sync-status-panel.tsx:127](../business-central-portal/components/sync-status-panel.tsx#L127)
- **Who is affected:** Every shop that works offline.
- **Suggested fix:** Handle each item separately on the server (a savepoint for each one) and return a clear result for each. In the portal, never delete sales in bulk; show each one first.
- **Size:** Medium
- **Data change needed:** No

#### C6. Barcode scanning at checkout fails every time

In online mode, scanning any barcode gives a server error, even for a product that exists. The query has a value that is never used, and the database refuses it. Adding a barcode through its own API request also fails. There is one more problem behind it: product barcodes are saved in capital letters but searched in small letters, so `ABC-1` would still not be found after the first fix. The mobile app's fully offline mode uses its own code and does not have this fault.

- **Result (24 December 2026):** Barcode scanning works, also with other upper and lower case letters.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:89](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L89), [repository.go:102](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L102), [repository.go:134](../business-central-backend/internal/catalog/adapters/outbound/postgres/repository.go#L134), [repository.go:189](../business-central-backend/internal/catalog/adapters/outbound/postgres/repository.go#L189), [pos-page.tsx:234](../business-central-portal/components/pos-page.tsx#L234)
- **Who is affected:** Every shop that scans barcodes while online.
- **Suggested fix:** Remove the unused value, use one rule for saving and searching codes, and add a test that uses a real database.
- **Size:** Small
- **Data change needed:** Yes, a small one: change saved codes to the same letter style.

### High

#### H1. Online backups can never work: their table does not exist

The code saves and lists merchant backups in a table called `merchant_backups`, but no database script creates it. Opening the list gives a server error, and a backup cannot be recorded. `docs/ERD.md` already notes that the table is missing. When this is fixed, three more things need care: normal staff would be allowed to download the whole merchant backup, the files are kept inside the release folder, which changes with every update, and the unused mobile upload code sends a different file field name from the one the server reads.

- **Result (24 December 2026):** The table exists and upload, list and download work. Downloads were also broken by a file that closed too early. The admin download button now sends the sign-in. No app screen uploads a backup yet, so database dumps stay necessary.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:26](../business-central-backend/internal/backup/adapters/outbound/postgres/repository.go#L26), [ERD.md:308](../docs/ERD.md#L308), [handler.go:127](../business-central-backend/internal/backup/adapters/inbound/http/handler.go#L127), [main.go:93](../business-central-backend/cmd/server/main.go#L93), [deploy-release.sh:42](../deploy/deploy-release.sh#L42), [cloud_backup_service.dart:44](../business_central_mobile/lib/core/backup/cloud_backup_service.dart#L44)
- **Who is affected:** Anyone who believes online backups are being made. The encrypted "export to file" in the mobile app is separate and is not affected.
- **Suggested fix:** Create the table, allow only the owner to download, and keep files in a fixed folder outside releases. Until then, hide the page. Check separately that you have normal database backups.
- **Size:** Medium
- **Data change needed:** Yes, a new table.

#### H2. A device can miss a change for ever

Each change gets a number before it is saved. If change 233 is slow and change 234 finishes first, a device reads up to 234 and never asks for 233 again. I repeated this in a test: the late change never arrived. Example: one shop changes a price, but a till keeps the old price until its data is fully reloaded.

- **Result (24 December 2026):** Change numbers are given at the end of a transaction, so a device cannot skip one.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:3345](../business-central-backend/internal/synchronization/adapters/outbound/postgres/repository.go#L3345), [repository.go:3583](../business-central-backend/internal/synchronization/adapters/outbound/postgres/repository.go#L3583)
- **Who is affected:** Merchants with several devices or shops working at the same time.
- **Suggested fix:** Give out the numbers one at a time for each merchant (a short lock), or do not read past changes that are still being saved.
- **Size:** Medium
- **Data change needed:** No

#### H3. Offline card and QR sales are always refused later

When there is no internet, the portal lets the cashier finish a sale paid by card or QR. When the internet returns, the server always refuses it. A cash sale is also refused if the price or tax changed in the meantime. The only choices are to retry (same answer) or delete. The goods and the money have already changed hands, but there is no sale and stock is not reduced. `TEMPORARY_OFFLINE_CAPABILITY_MATRIX.md` says this payment rule is intended, but the screen gives no way to finish the sale.

- **Result (24 December 2026):** Offline card and QR sales wait until an authorized person confirms the payment.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:679](../business-central-backend/internal/synchronization/adapters/outbound/postgres/repository.go#L679), [repository.go:692](../business-central-backend/internal/synchronization/adapters/outbound/postgres/repository.go#L692), [pos-page.tsx:343](../business-central-portal/components/pos-page.tsx#L343)
- **Who is affected:** Shops that sell offline.
- **Suggested fix:** Add a screen where the owner can accept the sale as it happened, correct it or cancel it. Until then, allow only cash offline.
- **Size:** Medium
- **Data change needed:** No

#### H4. Offline sales get the date of the sync, not the date of the sale

A sale made offline on Monday and sent on Wednesday is saved as a Wednesday sale. Daily totals are then wrong for both days.

- **Result (24 December 2026):** Offline sales keep their own time.
- **Status:** Confirmed (code)
- **Evidence:** [repository.go:757](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L757)
- **Who is affected:** Shops that sell offline.
- **Suggested fix:** Send the device time and save it as the sale time, with a sensible limit. Keep the sync time as well.
- **Size:** Small
- **Data change needed:** No

#### H5. Editing a refunded sale erases the refund

The edit feature deletes the old sale and creates it again. In my test I refunded 3.00 of a 6.00 sale and then edited the sale. The refund record was gone, and the payment showed 6.00 received again. The shop then appears to have 3.00 more than it really has, and the same money could be refunded twice.

- **Result (24 December 2026):** A sale with a refund can no longer be edited or deleted.
- **Status:** Confirmed (tested)
- **Evidence:** [transaction_corrections.go:70](../business-central-backend/internal/pos/adapters/outbound/postgres/transaction_corrections.go#L70)
- **Who is affected:** Owners who edit sales after a refund.
- **Suggested fix:** Refuse to edit or delete a sale that has a refund, or update it without deleting it.
- **Size:** Small to block it, large to redesign it
- **Data change needed:** No, but refunds that are already lost cannot be recovered automatically.

#### H6. Profit reports count tax as profit

Example from my test: a product costs 60 and sells for 100, with 10 tax and 5 delivery. The report shows net sales 110 and profit 50. The right answer is 100 and 40, because the tax belongs to the government. After a full refund the report still shows net sales 110 and a profit of -60. The refund also includes the delivery fee, but sales do not. Refunds are counted on the day of the sale, not the day of the refund. The transaction detail page calculates profit without tax, so the two screens disagree.

- **Result (24 December 2026):** Tax and delivery fees are no longer counted as profit. See REPORTS.md.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:107](../business-central-backend/internal/reports/adapters/outbound/postgres/repository.go#L107), [repository.go:123](../business-central-backend/internal/reports/adapters/outbound/postgres/repository.go#L123), [local_portal_reporting.dart:252](../business_central_mobile/lib/webview/local_portal_reporting.dart#L252)
- **Who is affected:** Every owner who uses reports; the tax part affects shops that charge tax.
- **Suggested fix:** Agree one written definition of net sales and profit, then use it in the server, the mobile app and the transaction page.
- **Size:** Medium
- **Data change needed:** No

#### H7. Daily reports use UTC days, not the shop's day

Yangon is 6 hours 30 minutes ahead of UTC, and Bangkok is 7 hours ahead. A sale at 02:52 on 24 December appeared under 23 December in my test. Everything sold before about 06:30 or 07:00 local time goes to the day before.

- **Result (24 December 2026):** Days follow the shop's time zone. Fully offline devices use the time zone of the device.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:145](../business-central-backend/internal/reports/adapters/outbound/postgres/repository.go#L145), [repository.go:151](../business-central-backend/internal/reports/adapters/outbound/postgres/repository.go#L151), [local_portal_reporting.dart:257](../business_central_mobile/lib/webview/local_portal_reporting.dart#L257)
- **Who is affected:** Shops that sell in the early morning or late at night, in every country that is not on UTC.
- **Suggested fix:** Group days by the shop's own time zone, which is already saved in the shop settings.
- **Size:** Small
- **Data change needed:** No

#### H8. Staff can read profit and cost through the API

The portal hides reports from staff, but the server does not check. My staff account opened the profit report directly. Product cost (`original_price`) is also sent to staff devices.

- **Result (24 December 2026):** Cost and profit are removed from every answer to users without the reports.read right.
- **Status:** Confirmed (tested)
- **Evidence:** [handler.go:15](../business-central-backend/internal/reports/adapters/inbound/http/handler.go#L15), [repository.go:139](../business-central-backend/internal/catalog/adapters/outbound/postgres/repository.go#L139)
- **Who is affected:** Merchants who want to keep cost and profit private.
- **Suggested fix:** Check for owner or a reports permission on the server, and leave cost out for staff.
- **Size:** Small
- **Data change needed:** No

#### H9. Staff can change shop settings, such as tax, through the sync route

The normal settings request correctly refuses staff. The same change sent through the offline sync route was accepted. A staff member could set tax to 0.

- **Result (24 December 2026):** Settings sent through sync need the same right as the normal settings page.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:538](../business-central-backend/internal/synchronization/adapters/outbound/postgres/repository.go#L538), [repository.go:586](../business-central-backend/internal/synchronization/adapters/outbound/postgres/repository.go#L586)
- **Who is affected:** Every merchant with staff.
- **Suggested fix:** Use the same owner check in the sync route. Then compare every other sync action with its normal request.
- **Size:** Small
- **Data change needed:** No

#### H10. Staff in shop A can see and take payment for repairs in shop B

My shop A staff account listed shop B's service orders, read the payments of a shop B repair and recorded a new payment on it. The main repair list and repair page do check the shop; these other requests do not. The list of customers' repair devices is also shared.

- **Result (24 December 2026):** Repairs, services and their payments check the shop of the staff member.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:489](../business-central-backend/internal/services/adapters/outbound/postgres/repository.go#L489), [repository.go:2116](../business-central-backend/internal/services/adapters/outbound/postgres/repository.go#L2116), [repository.go:2130](../business-central-backend/internal/services/adapters/outbound/postgres/repository.go#L2130), [repository.go:776](../business-central-backend/internal/services/adapters/outbound/postgres/repository.go#L776)
- **Who is affected:** Merchants with two or more shops.
- **Suggested fix:** Add one shared shop check to every repair and service request.
- **Size:** Medium
- **Data change needed:** No

#### H11. Any staff member can refund, and refunded goods do not go back into stock

The server lets every staff member with normal write access refund a sale; `AUTHORIZATION_MATRIX.md` says staff refunds are "usually no". Also, stock stayed at 9 after a full refund of 1 item. If the customer returned the item, stock is now wrong. A refund without returned goods can be right, so the system needs to ask.

- **Result (24 December 2026):** Refunds need the orders.refund right and can put goods back into stock.
- **Status:** Confirmed (tested)
- **Evidence:** [handler.go:291](../business-central-backend/internal/pos/adapters/inbound/http/handler.go#L291), [repository.go:856](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L856), [AUTHORIZATION_MATRIX.md:58](../docs/AUTHORIZATION_MATRIX.md#L58)
- **Who is affected:** Shops that give refunds. The current portal has no POS refund button, so this is an API problem today.
- **Suggested fix:** Add a refund permission and a question: "Were the goods returned?"
- **Size:** Medium
- **Data change needed:** No

#### H12. The next customer can be charged the last customer's delivery fee

After a sale the POS clears the cart, name and phone, but not the delivery fee, delivery person, manual discount or note. They are also saved in the draft and come back when the page opens again. Example: customer 1 pays a 5.00 delivery fee. Customer 2 buys one drink in the shop and can be charged 5.00 more. A manual discount stays in the same way.

- **Result (24 December 2026):** All checkout fields are cleared for the next customer.
- **Status:** Confirmed (code)
- **Evidence:** [pos-page.tsx:393](../business-central-portal/components/pos-page.tsx#L393), [pos-page.tsx:432](../business-central-portal/components/pos-page.tsx#L432)
- **Who is affected:** Shops that use delivery fees, manual discounts or notes.
- **Suggested fix:** Clear all of these fields after every sale and in the saved draft. Show the full total, with fees, before payment.
- **Size:** Small
- **Data change needed:** Yes on devices: clear old saved drafts once.

#### H13. A manual discount larger than the first product fails

The whole discount is put on the first line. If the first product costs 3 and the discount is 10, the server gives an error, even when the cart total is 100. It works if the expensive product was added first.

- **Result (24 December 2026):** A discount is spread over all products.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:697](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L697), [repository.go:698](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L698)
- **Who is affected:** Shops that give manual discounts.
- **Suggested fix:** Share the discount between all lines, as the mobile offline code does.
- **Size:** Small
- **Data change needed:** No

#### H14. Sign-out, password change and login lock do not fully work

(1) After sign-out, the long-life token still works. (2) After a password change, old devices stay signed in. (3) The code should lock an account after 5 wrong passwords, but the count is cancelled each time, so the lock never happens. A limit on requests per minute still exists. (4) Admin "Sign out" only clears the browser and does not tell the server.

- **Result (24 December 2026):** Sign-out and password change end the sessions, and the login lock works.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:202](../business-central-backend/internal/auth/adapters/outbound/postgres/repository.go#L202), [repository.go:207](../business-central-backend/internal/auth/adapters/outbound/postgres/repository.go#L207), [repository.go:345](../business-central-backend/internal/auth/adapters/outbound/postgres/repository.go#L345), [handler.go:372](../business-central-backend/internal/auth/adapters/inbound/http/handler.go#L372), [admin-shell.tsx:89](../business-central-admin/components/admin-shell.tsx#L89)
- **Who is affected:** Everyone, mainly when a phone is lost or a staff member leaves. (Deactivated accounts are blocked correctly.)
- **Suggested fix:** Save the wrong-password count before returning the error. On sign-out and password change, cancel the long-life tokens.
- **Size:** Small
- **Data change needed:** No

### Medium

#### M1. Two open tabs can sign the user out

The long-life token works only once. If two tabs renew at the same moment, one succeeds. The other is refused and deletes the shared session.

- **Result (24 December 2026):** Only one tab renews the sign-in at a time.
- **Status:** Confirmed (code)
- **Evidence:** [api.ts:63](../business-central-portal/lib/api.ts#L63), [api.ts:81](../business-central-portal/lib/api.ts#L81)
- **Who is affected:** People who use two tabs.
- **Suggested fix:** Let only one tab renew at a time (browser lock), or read the saved session again before signing out.
- **Size:** Small
- **Data change needed:** No

#### M2. Managers can be created but cannot sign in to the portal

Admin offers a Manager role, but the portal refuses managers with the message "Manager access is not available in this portal release yet".

- **Result (24 December 2026):** Managers can sign in to the portal for daily work.
- **Status:** Confirmed (code)
- **Evidence:** [auth.tsx:233](../business-central-portal/lib/auth.tsx#L233)
- **Who is affected:** Merchants who want managers.
- **Suggested fix:** Finish the manager role, or remove it from the choices.
- **Size:** Medium
- **Data change needed:** No

#### M3. Admin cannot create staff

The server needs a shop for every staff account. The admin form has no shop field, so saving a staff member always fails with "Staff must be assigned to one shop".

- **Result (24 December 2026):** The admin form asks for the shop when it creates staff.
- **Status:** Confirmed (tested)
- **Evidence:** [page.tsx:195](../business-central-admin/app/users/page.tsx#L195)
- **Who is affected:** Platform admins.
- **Suggested fix:** Add a shop choice to the form.
- **Size:** Small
- **Data change needed:** No

#### M4. A repair stays "Paid" after a new part is added

A repair of 20 was fully paid. I added a part, so the total became 23. The repair still showed PAID and COMPLETED, so staff would not ask for the missing 3.

- **Result (24 December 2026):** The paid state is calculated again when a part is added.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:2474](../business-central-backend/internal/services/adapters/outbound/postgres/repository.go#L2474), [repository.go:2570](../business-central-backend/internal/services/adapters/outbound/postgres/repository.go#L2570)
- **Who is affected:** Repair shops.
- **Suggested fix:** Recalculate the payment status every time the total changes.
- **Size:** Small
- **Data change needed:** Yes: recheck old repairs.

#### M5. A repair becomes "Completed" as soon as it is paid

If the customer pays everything when leaving the phone, the repair is marked completed at once, although no work was done. The docs do not explain this, so please confirm what you want.

- **Result (24 December 2026):** Paying no longer finishes a repair, also in offline mode.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:2183](../business-central-backend/internal/services/adapters/outbound/postgres/repository.go#L2183), [local_portal_repairs.dart:939](../business_central_mobile/lib/webview/local_portal_repairs.dart#L939)
- **Who is affected:** Repair shops that take full payment first.
- **Suggested fix:** Keep payment status and work status separate.
- **Size:** Small
- **Data change needed:** No

#### M6. Deleting a repair or service order always fails

The request always gives a server error because two data types do not match. The portal has no button for it today.

- **Result (24 December 2026):** Repair and service orders without payments or stock can be deleted. Others are refused with a clear message.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:561](../business-central-backend/internal/services/adapters/outbound/postgres/repository.go#L561), [repository.go:2111](../business-central-backend/internal/services/adapters/outbound/postgres/repository.go#L2111), [repository.go:65](../business-central-backend/internal/services/adapters/outbound/postgres/repository.go#L65)
- **Who is affected:** API users only, today.
- **Suggested fix:** Correct the type, or remove the unused request.
- **Size:** Small
- **Data change needed:** No

#### M7. The same customer is created again and again

Two repairs with the same phone number made two customers. Telegram orders do the same, and the mobile offline app adds a customer for every sale, even with an empty name. A POS sale with a name but no phone does not save a customer record at all. Customer history is split and counts are wrong.

- **Result (24 December 2026):** The same phone number is the same customer. Safe duplicates are merged by migration 0058.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:931](../business-central-backend/internal/services/adapters/outbound/postgres/repository.go#L931), [draft.go:148](../business-central-backend/internal/telegram/adapters/outbound/postgres/draft.go#L148), [local_portal_sales.dart:748](../business_central_mobile/lib/webview/local_portal_sales.dart#L748), [repository.go:741](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L741)
- **Who is affected:** Shops that use the customer list.
- **Suggested fix:** Look for the phone number first, then create. Offer a "merge customers" tool.
- **Size:** Medium
- **Data change needed:** Yes: merge old duplicates.

#### M8. Invoices mix all shops and can say "Paid" when money is owed

The invoice list does not use the selected shop for the owner and stops at 500 without a message. A sale with an unpaid delivery of 5 still showed "Paid". The invoice window also loads every invoice just to show one, so it will become slow, and older invoices cannot be opened.

- **Result (24 December 2026):** Invoices follow the shop and show the amount that is still owed.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:124](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L124), [repository.go:134](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L134), [repository.go:148](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L148), [invoice-detail-modal.tsx:180](../business-central-portal/components/invoice-detail-modal.tsx#L180)
- **Who is affected:** Owners with several shops or many invoices.
- **Suggested fix:** Filter by shop, add pages, add "get one invoice", and show the unpaid delivery amount.
- **Size:** Medium
- **Data change needed:** No

#### M9. Some other lists ignore the selected shop

Stock conversion history shows all shops and stops at 100. Lines waiting for receipt also ignore the shop. The barcode search trusts the shop sent by the browser.

- **Result (24 December 2026):** The other lists follow the selected shop.
- **Status:** Confirmed (code)
- **Evidence:** [stock_conversion.go:292](../business-central-backend/internal/operations/adapters/outbound/postgres/stock_conversion.go#L292), [repository.go:88](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L88)
- **Who is affected:** Merchants with several shops.
- **Suggested fix:** Use the same shop check as the new Storage fix.
- **Size:** Small
- **Data change needed:** No

#### M10. A merchant can have two default price lists

I could mark two price lists as default. The screens then choose in different ways: POS uses the default list, while Storage and product edit look for RETAIL first. Staff can see one price in Storage and another at checkout.

- **Result (24 December 2026):** A merchant has exactly one default price list.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:148](../business-central-backend/internal/operations/adapters/outbound/postgres/repository.go#L148), [repository.go:173](../business-central-backend/internal/operations/adapters/outbound/postgres/repository.go#L173), [repository.go:331](../business-central-backend/internal/catalog/adapters/outbound/postgres/repository.go#L331)
- **Who is affected:** Merchants with more than one price list.
- **Suggested fix:** Allow only one default in the database, and use one shared rule to pick the price.
- **Size:** Medium
- **Data change needed:** Yes: fix duplicates, then add the rule.

#### M11. Changing the merchant currency only changes the label

I changed USD to EUR. The price list stayed USD, but a new sale of the same amount was saved as EUR. A 100 USD item became a 100 EUR item, and reports then add both together.

- **Result (24 December 2026):** The currency cannot change after prices or sales exist.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:689](../business-central-backend/internal/auth/adapters/outbound/postgres/repository.go#L689)
- **Who is affected:** Merchants whose currency is changed after they start.
- **Suggested fix:** Block the change after the first price or sale.
- **Size:** Small
- **Data change needed:** No

#### M12. A merchant can change their own paid plan

The merchant's own settings request also accepts the pricing plan (Starter, Growth, Professional, Enterprise) and POS level. An owner could move to a higher plan without paying.

- **Result (24 December 2026):** Only a platform administrator can change the plan.
- **Status:** Confirmed (code)
- **Evidence:** [repository.go:689](../business-central-backend/internal/auth/adapters/outbound/postgres/repository.go#L689), [repository.go:1077](../business-central-backend/internal/auth/adapters/outbound/postgres/repository.go#L1077)
- **Who is affected:** Your business income.
- **Suggested fix:** Only a platform admin should change the plan.
- **Size:** Small
- **Data change needed:** No

#### M13. When several people sell the last item, they see a server error

With 5 sales at once for 1 item, one worked and stock stayed correct. The other four got "500 server error" instead of "Not enough stock". In offline sync the same error blocks the whole group (C5).

- **Result (24 December 2026):** Users see a clear message that there is not enough stock.
- **Status:** Confirmed (tested)
- **Evidence:** [schema.sql:4663](../business-central-backend/schema.sql#L4663), [repository.go:771](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L771)
- **Who is affected:** Busy shops.
- **Suggested fix:** Return a clear "Not enough stock" message.
- **Size:** Small
- **Data change needed:** No

#### M14. Technical database errors are shown to users

Many failures send the raw database message to the screen, with table and rule names. It is confusing and gives extra information to an attacker.

- **Result (24 December 2026):** Technical database errors are logged on the server and no longer shown to users.
- **Status:** Confirmed (tested)
- **Evidence:** [handler.go:654](../business-central-backend/internal/auth/adapters/inbound/http/handler.go#L654), [handler.go:574](../business-central-backend/internal/pos/adapters/inbound/http/handler.go#L574)
- **Who is affected:** Everyone.
- **Suggested fix:** Log the details and show a simple message.
- **Size:** Small
- **Data change needed:** No

#### M15. Telegram orders do not charge tax

A shop with tax switched on charges tax in the POS. The Telegram order code never reads the tax setting, so the same product is sold without tax.

- **Result (24 December 2026):** Telegram orders charge tax like the POS.
- **Status:** Confirmed (code)
- **Evidence:** [draft.go:138](../business-central-backend/internal/telegram/adapters/outbound/postgres/draft.go#L138)
- **Who is affected:** Shops that charge tax and sell on Telegram.
- **Suggested fix:** Use the same price calculation as the POS.
- **Size:** Medium
- **Data change needed:** No

#### M16. Telegram order numbers can repeat

The number is "orders today + 1". If one order is deleted, or two arrive together, the same number is made again and the new order fails.

- **Result (24 December 2026):** Telegram order numbers are unique.
- **Status:** Confirmed (code)
- **Evidence:** [draft.go:138](../business-central-backend/internal/telegram/adapters/outbound/postgres/draft.go#L138)
- **Who is affected:** Shops that sell on Telegram.
- **Suggested fix:** Use a counter that never goes back.
- **Size:** Small
- **Data change needed:** No

#### M17. Important indexes are missing and lists load everything

An index is like the index of a book; without it the database reads every page. These have none: variants by product; orders by location and date, and by customer; order lines by variant; stock movements by location; balances by variant; prices by variant; repairs by customer; service orders by shop. Several lists also load all rows, then cut out one page in the server, and ask extra questions for each row (product images, repairs, invoices). It works with small data and becomes slow later. I did not measure speed with large data.

- **Result (24 December 2026):** The missing indexes were added and long lists are paged by the database.
- **Status:** Confirmed (code)
- **Evidence:** [schema.sql:296](../business-central-backend/schema.sql#L296), [list_query.go:49](../business-central-backend/internal/app/list_query.go#L49), [repository.go:148](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L148)
- **Who is affected:** Merchants with a lot of data.
- **Suggested fix:** Add the indexes first, then move paging into the database.
- **Size:** Small for indexes, large for paging
- **Data change needed:** Yes, indexes only.

#### M18. Some tables do not have the full safety lock

The lock is not forced on: `ai_conversations`, `ai_messages`, `deliveries`, `payment_type_categories`, `repair_order_images`, `repair_payment_allocations`, `shop_modules`, `platform_admin_identities`, `telegram_webhook_updates`, `repair_drafts`, `ai_chat_deletion_logs` and the `receptionist_*` tables. Because the app user owns the tables, the lock does not apply to it there. The normal checks in the code still work, so this is a missing second layer. `ARCHITECTURE.md` says it is on for all tenant tables.

- **Result (24 December 2026):** Every table with merchant data has the full safety lock.
- **Status:** Confirmed (tested)
- **Evidence:** [ARCHITECTURE.md:142](../docs/ARCHITECTURE.md#L142), [schema.sql:6029](../business-central-backend/schema.sql#L6029)
- **Who is affected:** No known leak today.
- **Suggested fix:** Force the lock on every table with merchant data, after C1 is fixed.
- **Size:** Medium
- **Data change needed:** Yes, rules only.

#### M19. All users may share one login limit

The server limits login attempts for each internet address. If traffic comes through the Cloudflare tunnel, the web server may see one local address for everybody. One person with many wrong passwords could then block login for all merchants.

- **Result (24 December 2026):** The server takes the visitor's own address from Cloudflare. Not checked on the live server.
- **Status:** Needs checking
- **Evidence:** [setup-vps.sh:113](../deploy/setup-vps.sh#L113), [api.go:118](../business-central-backend/internal/adapters/inbound/http/api.go#L118)
- **Who is affected:** Everyone, if the tunnel is used.
- **Suggested fix:** Read the real address from Cloudflare in the web server settings.
- **Size:** Small
- **Data change needed:** No

#### M20. Admin forms are easy to misuse

The shop address must be typed as raw code (JSON). Deactivating a user has no "Are you sure?". After a merchant is created, the role list shows only the new role until the page is loaded again.

- **Result (24 December 2026):** Shops have normal address fields, and deactivating a user asks first.
- **Status:** Confirmed (code)
- **Evidence:** [page.tsx:24](../business-central-admin/app/shops/page.tsx#L24), [page.tsx:182](../business-central-admin/app/users/page.tsx#L182)
- **Who is affected:** Platform admins.
- **Suggested fix:** Use normal address fields, ask before deactivating, and reload the roles.
- **Size:** Small
- **Data change needed:** No

### Low

#### L1. Duplicate indexes and duplicate links

17 indexes are exact copies of another one, and some table links are defined twice on orders, payments and repair orders. They waste space and slow down saving a little.

- **Result (24 December 2026):** Exact duplicates were removed.
- **Status:** Confirmed (tested)
- **Evidence:** [schema.sql:7504](../business-central-backend/schema.sql#L7504), [schema.sql:8135](../business-central-backend/schema.sql#L8135)
- **Who is affected:** Nobody directly.
- **Suggested fix:** Remove the copies.
- **Size:** Small
- **Data change needed:** Yes, small.

#### L2. Old request keys are never cleaned

Each sale saves a key that stops double charging. Keys have an end date, but nothing deletes them, so the table only grows.

- **Result (24 December 2026):** Old request keys are deleted 30 days after they expire.
- **Status:** Confirmed (code)
- **Evidence:** [repository.go:870](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L870)
- **Who is affected:** Nobody yet.
- **Suggested fix:** Delete expired keys once a day.
- **Size:** Small
- **Data change needed:** No

#### L3. A free sale is not possible

A sale with a 100% discount is refused, because the total must be more than zero.

- **Result (24 December 2026):** A free sale is possible, also offline.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:472](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L472), [repository.go:728](../business-central-backend/internal/pos/adapters/outbound/postgres/repository.go#L728)
- **Who is affected:** Shops that give free items.
- **Suggested fix:** Decide if you want it. If yes, allow a total of 0.
- **Size:** Small
- **Data change needed:** No

#### L4. An unused offline repair route is broken

The server accepts an offline action called `REPAIR_TICKET`, but tickets made this way have no stock location, so parts cannot be added. The portal does not use it; it sends repairs another way.

- **Result (24 December 2026):** The route works.
- **Status:** Confirmed (tested)
- **Evidence:** [repository.go:2352](../business-central-backend/internal/synchronization/adapters/outbound/postgres/repository.go#L2352)
- **Who is affected:** Nobody today.
- **Suggested fix:** Remove it, or repair it before use.
- **Size:** Small
- **Data change needed:** No

#### L5. Unused code

Examples: POS sessions and terminals, appointments and notes, stock checkout, and the mobile cloud backup class. The code must be kept safe but gives you nothing.

- **Result (24 December 2026):** The list is below. The mobile cloud backup class was wrong and is now correct and tested. Nothing was removed, because removing a route changes the public contract; that is a decision for the owner.
- **Not used by the portal or the mobile app:** `/pos/terminals`, `/pos/sessions`, `/services/appointments` and the appointments and notes of a service order, `/inventory/stock-checkout`, and the mobile class `CloudBackupService`.
- **Status:** Needs checking
- **Evidence:** [cloud_backup_service.dart:10](../business_central_mobile/lib/core/backup/cloud_backup_service.dart#L10)
- **Who is affected:** Developers.
- **Suggested fix:** Make a list, then finish or remove each one.
- **Size:** Medium
- **Data change needed:** No

#### L6. A promotion saved without a minimum amount gives a server error

The portal always sends the minimum amount, so users do not see this. Other API users can.

- **Result (24 December 2026):** A missing minimum amount counts as 0.
- **Status:** Confirmed (tested)
- **Evidence:** [schema.sql:1199](../business-central-backend/schema.sql#L1199)
- **Who is affected:** API users only.
- **Suggested fix:** Use 0 when it is missing.
- **Size:** Small
- **Data change needed:** No

## Before you build the "shared products" switch

> **Done (24 December 2026).** The switch is built and handles every point below; see "Product list of a shop" in `API_CONTRACT.md`. Categories, brands, units and price-list names stay shared on purpose.

You plan a switch for each shop: on means the shop uses the merchant's shared products, off means it has its own private products. These things make it harder. They are not mistakes today.

- **SKU and barcode are unique for the whole merchant** ([schema.sql:296](../business-central-backend/schema.sql#L296), [:297](../business-central-backend/schema.sql#L297), [:1057](../business-central-backend/schema.sql#L1057)). Two shops could not both have a private product with barcode 885001.
- **Products have no shop.** Categories, brands, units, attributes, promotions and price lists also belong to the whole merchant, with one price per product per price list.
- **Offline sync sends product changes to every device of the merchant.** Private products would appear in other shops.
- **Some saved product lists on devices are not separated by shop**, so a shop change could show the wrong products.
- **Repairs, Telegram, promotions and stock conversion** search all products of the merchant. Each needs the new rule.
- **You must decide** what happens to old sales, stock and prices when a shop turns the switch off.

Fix C1, C4, C6, H2 and M10 first. They touch the same code.

## Suggested fixing order

Each step can be done and released on its own.

1. **Security, small changes:** C2, H8, H9, H14. Also check for staff who already have the owner role.
2. **Checkout works again:** C3, C4 (server part), C6, H12, H13.
3. **No lost offline sales:** C5, H2, H3, H4, M13.
4. **Database user and backups:** check the live server today, then C1, H1, M18, M19.
5. **Money and reports:** H5, H6, H7, M10, M11, M12.
6. **Shop separation and refunds:** H10, H11, M8, M9.
7. **Portal lists and sign-in:** rest of C4, M1, M2.
8. **Repairs and customers:** M4, M5, M6, M7.
9. **Admin and Telegram:** M3, M15, M16, M20.
10. **Speed and cleaning:** M17, M14, all Low items.
11. **Then** the shared products switch.

## What I checked

| | Backend | Portal | Admin | Mobile |
|---|---|---|---|---|
| Logic and shop separation | Tested | Read | Read | Read in part |
| Features | Tested | Read | Read in part | Read in part |
| Database design | Tested | Not used | Not used | Read in part |
| Queries and indexes | Tested | Not used | Not used | Read in part |
| Offline and sync | Tested | Read, unit tests | Not used | Read in part |
| Screens and ease of use | Not used | Read only | Read only | Not checked |

- I started private copies of the backend with a temporary database and removed them afterwards. I never connected to an existing database.
- Backend tests passed, but its database tests were skipped because they need their own database setting. All 358 portal unit tests and the portal type check passed. **These tests did not catch the problems above**, so new tests are needed.
- I searched for every query that sets "who is asking" too late (see C1). The affected files are `operations/repository.go`, `custom_themes.go`, `payment_types.go`, `stock_conversion.go`, `catalog/repository.go`, `pos/repository.go` and `services/repository.go`. The new Storage query is already correct.

## What I did not check

- The live server: its settings, database user, data and speed.
- The portal browser tests, because they overwrite saved screenshots, and the mobile tests and admin build. I did not run them.
- Screens on a real phone, colours, screen readers and printing. I only read that code, so there may be more screen problems than I list.
- The mobile code for catalogue, serial numbers, conversions, related products and the full repair flow was only searched, not read line by line. The upgrade steps from old mobile database versions were not tested.
- The internal logic of the public AI receptionist, and real Telegram, Google, Cloudflare and AI connections.
- A full comparison of a database upgraded from an old version with a new one from `schema.sql`.
- Speed with a large amount of data.

## Second check (24 December 2026)

A later check of all projects found the problems below. All of them were fixed on the same day, except where the result says otherwise. Speeds were measured on a development computer with generated data.

| Problem | Result |
|---|---|
| A sale retried after a lost connection was rejected, or recorded twice after a `502`. Refunds had the same error | Fixed on the server and in the portal |
| History failed after 15 s with 10,000 orders; sales by day took 10 s | Fixed: 0.15–0.3 s and 0.42 s |
| The offline app needed 55 s for its history with 2,000 orders | Fixed: 0.46 s |
| Staff could change prices, products and promotions, and sell in other shops | Fixed: the server refuses it |
| Confirmed Telegram orders could not be refunded in full | Fixed (migration 0059) |
| An offline sale was lost when its product had been withdrawn | Fixed |
| Offline backups could not be restored | Fixed for a new installation. Automatic cloud upload is still not part of the app |
| Unpriced items were sold for 0 next to priced ones | Fixed: refused |
| Refunded sales, returned deposits and free repairs showed a wrong payment status | Fixed |
| Correcting a sale moved its dates and removed its promotion | Fixed |
| Top products ignored refunds | Fixed |
| A quote without a shop left out tax | Fixed |
| Customers with only a phone number were dropped | Fixed |
| A shop limit could not be removed; admin saved users in two steps | Fixed |
| New Complex merchants had no unit or price list, and entered prices were ignored | Fixed |
| A promotion could not be limited to a whole product, and each app applied limits differently | Fixed |
| Foreign keys without an index | Fixed (migration 0059) |
| A member saw a closed page for a moment before being moved away | Fixed |
| "Offline checkouts" also listed sales of other devices | Fixed |
| Phone history filters, Storage labels, sync colour, POS names, quantities, admin errors | Fixed |
| Managers cannot see reports or give refunds | Not changed: this is the documented default. With `reports.read` the server answers, but the portal keeps the Reports page for the owner |
| About 100 tables are not used by the code | Not changed: deleting tables can delete data, so the owner should decide |

Not checked: real Telegram, AI and Google connections, a real phone, file picker and printer, and the live server.
