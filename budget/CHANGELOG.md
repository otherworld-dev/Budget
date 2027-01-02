# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed
- **The Money Flow report is readable with a lot of categories.** The chart is now as tall as your categories need, each name has its own space and the bands no longer cross. Above the chart you can sort by largest first or alphabetically, change the spacing and zoom in or out, and it is remembered in your browser. Requested by @St0rml ([#519](https://github.com/otherworld-dev/Budget/issues/519))

## [3.6.0] - 2026-12-31

### Added
- **A year plan on the Budget page.** The new **Year plan** tab shows income, costs and what is left for every month of a year, from two years back to two years ahead. Bills and recurring income sit in the month they are due, and a budget adds only what the bills in it leave over, so nothing counts twice. Requested by @cri217 ([#507](https://github.com/otherworld-dev/Budget/issues/507))
- **Bills in a column of their own on the Budget page.** With this turned on in Settings, the amount you type is for everything apart from the bills, and the category's bills are added on top, either as a monthly average or in full in the month they are due. Envelopes always use the month due. A month that has closed counts what its bills took, so paying off, pausing or changing a bill leaves it as it was. Deleting a bill does not, as its payments are no longer linked to it. Off by default. Requested by @cri217 ([#507](https://github.com/otherworld-dev/Budget/issues/507))
- **A budget for one month only.** Pick **This month** as a category's period to give it an amount for that month, and the normal budget comes back the month after. Requested by @cri217 ([#507](https://github.com/otherworld-dev/Budget/issues/507), [#508](https://github.com/otherworld-dev/Budget/issues/508))
- **Move money between envelopes.** **Move money** on the Budget page takes an amount from one envelope and gives it to another, from the month you are looking at on. Past moves are listed and can be undone, and no transaction is made. Requested by @nielsvissers ([#495](https://github.com/otherworld-dev/Budget/issues/495))
- **Combined budgets.** One limit over several categories, for all your accounts or only some of them, with its own progress and alerts. It is an extra limit next to the category budgets, so it isn't added to the totals. Requested by @bayukael ([#503](https://github.com/otherworld-dev/Budget/issues/503))
- **Leave an account out of budgets.** An account can be left out of budgets while it still counts in reports and balances. Requested by @bayukael ([#503](https://github.com/otherworld-dev/Budget/issues/503))
- **Investments: keep track of shares, funds and ETFs.** A new **Investments** page holds a portfolio for each account you have securities in. Enter what you buy and sell, dividends, fees and stock splits, and type in a price now and then. You see what each holding cost, what it is worth and what every sale gained, with the shares bought first sold first. A transaction can add its cash to the account you pay from, or link the one your bank import brought in; buying and selling stays out of your income and spending, dividends count as income and fees as spending. Portfolios count in your net worth unless you turn that off, and there is an **Investments** dashboard tile (off by default). Prices are not downloaded. If you already track the same holdings in an account of the type Investment, let only one of the two count. Requested by @fim-lab ([#500](https://github.com/otherworld-dev/Budget/issues/500))
- **Tags on the parts of a split.** Each part of a split transaction can have its own tags, picked under its row in the transaction form: your global tags and those of the part's category. Savings goals and tag reports count just that part's amount, so one transfer of 500 can put 300 towards one goal and 200 towards another, and filtering by a tag finds the split and shows the part. A tag on the transaction itself still counts all of it. Requested by @EtienneLavanant ([#496](https://github.com/otherworld-dev/Budget/issues/496)) and @SGiersch ([#515](https://github.com/otherworld-dev/Budget/issues/515))
- **Rules reach the parts of a split.** Running rules over existing transactions now also checks each part of a split by its own description and amount, and can set its category, description and tags. A rule that only looks at the vendor or account fills in parts without a category and leaves the rest alone. The preview and the results mark split parts. Requested by @micha-83 ([#506](https://github.com/otherworld-dev/Budget/issues/506))
- **Shared expenses someone else paid.** Splitting a transaction now asks who paid, so if a contact fronted it, or it came out of a joint account, you owe them your share and everyone else owes you theirs. **Add expense paid by someone else** on the Shared Expenses page records one without a transaction of your own. **Record Payment** works in both directions and can settle just the difference. Requested by @g0atr1der ([#477](https://github.com/otherworld-dev/Budget/issues/477)) and @EtienneLavanant ([#489](https://github.com/otherworld-dev/Budget/issues/489))
- **Link as Transfer for a whole selection.** Select transactions, choose **Link as Transfer...** and pick the other account. Each one is linked to the row there with the same amount in the opposite direction and the nearest date, and where there is none the other side can be created for you. Anything that can't be a transfer is left alone and listed with the reason. Requested by @pern0x ([#510](https://github.com/otherworld-dev/Budget/issues/510))
- **Recurring income can differ by month.** **Different amounts by month** in the income form takes an amount for any month that isn't the usual one, for interest, dividends or a bonus. The forecast, the budget, the year plan, the projected balances and the payment that gets booked all use the amount of the month it is due in. Requested by @cri217 ([#508](https://github.com/otherworld-dev/Budget/issues/508))
- **Projected balances for later years.** The Bills Calendar report shows the projected balance for up to five years ahead, each year carrying on from the December before it. Asked for by @ramoud78 ([#501](https://github.com/otherworld-dev/Budget/discussions/501))
- **Other SimpleFIN servers.** An administrator can list the servers bank sync may use besides simplefin.org, in the Admin Settings part of Budget's settings. They have to use https and a public host name. Requested by @alfierushby ([#514](https://github.com/otherworld-dev/Budget/issues/514))
- **Category lists follow the transaction's type.** Choosing **Expense** lists only your expense categories and **Income** only your income ones, so two categories with the same name, such as Donations given and Donations received, can't be mixed up. The list changes as soon as the type does, in the transaction form, the category editor in the transactions list and Quick Add, both the dashboard tile and the standalone page, and a category of the other type is cleared. **No category** is there for both, a transfer still lists every category, and a transaction already filed under a category of the other type keeps it when you open it. Requested by @EtienneLavanant ([#497](https://github.com/otherworld-dev/Budget/issues/497))
- **Save your filters.** **Save Filters...** on the Transactions page keeps the filters you have set under a name, and picking it from the list sets them all again. It replaces the **Save Preset** button, which never did anything.
- **When a goal will be reached.** Each savings goal shows the date it will be reached at the pace of the last three months, and whether that is in time for its target date. If it is behind, it says how much a month is needed.
- **The balance over time on the account page.** A chart of the balance for the last 30 days, 90 days or year.
- **Full bank details.** **Show full details** on the account page shows the whole account number, IBAN and so on once you have confirmed your password.
- **Undo a settlement.** A settlement can be undone from the contact's **Settlement History** tab, which opens the expenses it settled again. Settlements made before this version can only be removed, as there is no record of what they settled.
- **Remove an asset value.** The asset page lists every value recorded, and one entered by mistake can be deleted.
- **Change a scheduled pension contribution.** A schedule can now be edited, it no longer has to be deleted and added again.

### Changed
- **A much smaller download.** The app package goes from about 20 MB to about 5 MB. It carried every font of the library that makes the PDFs, of which Budget uses two, and debugging files.
- **Translations.** Budget is now fully translated into Swedish, German is complete again, Brazilian Portuguese has grown from about 600 strings to over 4,000, and French has a few new strings, from the translators on Weblate.

### Fixed
- **Bitcoin and other crypto amounts keep their decimals in Assets and reconciliation.** An asset's current value, purchase price and value history were saved to two decimal places, so 0.07500000 BTC came back as 0.08, and so was the statement balance of a reconciliation. Both now keep up to eight decimal places. Reconciling a crypto account also works at its currency's decimals: the amounts on the reconciliation bar and in the account's reconciliation history are shown in the account's currency, and Finish waits for the difference to be zero to the last decimal, where before anything under 0.005 counted as balanced. Accounts in ordinary currencies reconcile to the penny as before. Reported by @OrionOrb ([#511](https://github.com/otherworld-dev/Budget/issues/511))
- **Your own tags are no longer offered in an account someone shared with you.** The transaction form listed them, but the account's owner can't see them, so the transaction was saved without the tag and an error appeared. It now lists only the tags that can go there, and updates when you change the account or type. Tags you have already ticked stay ticked if they still fit.
- **Reports filtered to one account show its transfers.** Money moved to or from another of your accounts was left out as if all accounts were selected, in every report with an account filter and in its exports. Reported by @creatio-ex-nihilo ([#512](https://github.com/otherworld-dev/Budget/issues/512))
- **Reports on an account in another currency show the right symbol.** The amounts were right but had the symbol of your default currency, so €77 on a euro account came out as £77. The Reports page, the dashboard tiles set to one account and the transaction tiles now use the currency the money is in.
- **The last transactions can be ticked while reconciling.** The bar at the bottom of the window covered them, and the list couldn't be scrolled far enough to reach them. Reported by @SGiersch ([#516](https://github.com/otherworld-dev/Budget/issues/516)), fixed by @mvanhorn ([#518](https://github.com/otherworld-dev/Budget/pull/518))
- **Split rows fit on a phone.** The category box was squeezed to a few letters.
- **A transaction with two of the tags you filter by is exported once** in the CSV, not twice.
- **Shared expenses in crypto keep their decimals.** Splits and settlements were rounded to two decimal places.
- **A contact you owe in one currency and who owes you in another** now shows each amount in its own colour.
- **Quick Add takes a decimal comma.** Typing 7,25 on the Quick Add page saved 725 in some browsers. It also takes the small amounts of a crypto account now, and keeps to today's date where you are after a save.
- **A new interest rate goes to the account that is open.** After looking at one account with interest, **Add rate change** on another added the rate to the first one. **Track interest** is also kept when it is ticked while adding an account, and the interest is rounded instead of cut.
- **Debts in credit.** Ticking **This account is in credit** on its own saved nothing, and changing a debt in credit to a normal account turned its balance negative. A credit card in credit shows its limit plus what you have paid over, not less.
- **Account page.** The figures at the top follow when a transaction is added, changed or deleted, the opened date shows, mortgages and lines of credit are no longer labelled Unknown, and going past an agreed overdraft is what gets flagged, not using it.
- **Bulk actions leave out rows you can't see.** Rows ticked before the filter was changed stayed selected, so **Delete** also took them. The selection is now cleared when the filter changes, and after each bulk action.
- **The transaction list keeps up.** Changing an amount or date in the row updates the running balances and the total, pressing **Apply Filters** straight after typing uses what you typed, and a transaction moved to a future date becomes scheduled.
- **Nothing is lost when copying or transferring.** Duplicating a transaction keeps its tags and reference, and a new transfer keeps its receipt and **Exclude from forecast**.
- **Match All with a window of 0 days** looks for exact dates. It searched three days either way.
- **Leaving a reconciliation saves the last tick.** A row ticked just before **Leave** was lost, and the warning about changing a reconciled transaction now also comes on the account page.
- **Splitting a crypto transaction** works the remaining part out to all its decimals.
- **The tag filter works on Spending by Category, Income & Expenses and Money Flow, and in exports.** It was on the page but did nothing there, so the whole amount was shown as if it belonged to the tag. It is hidden on the two reports that can't use it.
- **Money Flow shows everything.** Categories three or more levels deep and money without a category were left out, so the surplus was too high.
- **The list behind a chart slice adds up to the slice.** It also listed transfers and accounts left out of reports. The rows for each account in the Summary report leave out excluded categories, as its totals do.
- **Dashboard tiles that never worked.** Large Transactions and Unmatched Transfers were always empty, Spending Velocity was always 0, and Reconciliation Status said every account was up to date. Payment Methods, Account Performance and Category Trends also showed the wrong figures.
- **The PDF of the Income & Expenses report** failed on PostgreSQL and MySQL servers. Reported by @tschroeer72 ([#521](https://github.com/otherworld-dev/Budget/issues/521))
- **The accounts on the dashboard stay in the same order.** On some databases they could swap places after an account changed. They are now sorted by name, unless you set your own order in the tile.
- **A second tile of the same kind on the dashboard** can be moved, changed and removed after opening the dashboard unlocked, not only after locking and unlocking it.
- **Dashboard layout.** The number of columns is kept after a reload, the two debt tiles stay once added, Account Income and Account Expenses can be added, and **Last 7 days** is seven days, not eight.
- **The forecast follows changes at once.** A new transaction or bill took up to five minutes to show.
- **Transfers between currencies use your own rate** when you have set one, and an amount going into a crypto account keeps its decimals.
- **Rules can be switched on and off from the list.** It failed for every rule made in the rule builder. The preview also shows money going out as negative.
- **Imports.** QIF files with the day first are read that way throughout, instead of mixing up day and month for the first twelve days. OFX names with an "&" in them come out right, and a CSV amount that isn't a number is reported instead of imported as 0.00. Files you have already imported are still recognised.
- **Payoff order is the order the debts are paid off in**, comparing strategies follows the chosen scenario, and debt progress counts from what was owed when the plan was made active. Somebody exactly on plan was told they were behind.
- **Assets.** A value entered for an earlier date no longer replaces the current value.
- **Pensions.** The details show the balance, contribution, return and retirement age, and the retirement age of a defined benefit pension is saved.
- **Boxes can be emptied again** on assets, pensions and savings goals. The old value came back.
- **Categories.** Search finds subcategories under a collapsed parent, the account and period boxes of the category chart are back, and deleting a parent together with its subcategories no longer ends in an error.
- **Bills, income and transfers.** The open tab stays filtered after a payment, **Expected Soon** lists only the income of the next 7 days, a bill split with a single part is refused instead of being dropped, and marking a transfer as paid can be undone.
- **Bank sync says why SimpleFIN refused a connection**, instead of only that it failed.
- **Most Used on the Tags page** is the tag on the most transactions. It was the first one in the list.
- **Resetting the settings** no longer brings the release notes back up.
- **Dark theme and phones.** The badges on the Rules and Exchange Rates pages can be read in the dark theme, and System Info fits a phone.

## [3.5.0] - 2026-12-05

### Added
- **What if? on the Forecast page.** Scenario modelling was listed as a forecast feature from the start but never made it onto the page. A new **What If?** section under the balance projection lets you change your income or spending by a percentage, add an amount every month (a minus for a new bill) and a one-off amount in a month you pick, such as a big purchase. The balance chart gets a dashed **What if** line next to the forecast, and the section says where your balance would end up, how far that is from the forecast, and its lowest point, or the month it would go below zero. It works on the forecast's own months as you type and nothing is saved. Asked about by @ZackosQc ([#487](https://github.com/otherworld-dev/Budget/discussions/487))
- **Exclude from forecast in Bulk Edit.** The **Edit Fields** dialog for selected transactions has a **Forecast** choice, so you can exclude or include all of them at once. It starts on **Don't change**, which keeps each transaction's own setting. Asked for by @SGiersch ([#491](https://github.com/otherworld-dev/Budget/issues/491))
- **The forecast puts what you have planned in its month.** Bills and recurring income only set a floor under the projected averages, so a yearly bonus counted a twelfth in every month, and a one-off bill, a planned investment or a transaction dated after today did not count at all. Each projected month now adds the bills due in it on the Bills page's schedule, recurring income on its expected dates and transactions you have already entered for it, on top of the average of the rest of your history. Bill payments and the payments of a recurring income are left out of that average, so nothing counts twice: each date a bill or income fell on takes the one payment near it that is linked to it, booked under its name (as **Mark Received**, **Mark Paid** and auto-create do) or has every word of its pattern, preferring one within a fifth of the amount but taking one at any amount, so a month with overtime stays the salary's. Without a pattern, a payment within a fifth of the amount in the bill's or income's own account counts too, so a salary the bank books under the employer's name is recognised; before a bill was added, only at its exact amount. One payment per date, so a bill with a pattern like AMAZON doesn't take every purchase out of the average, and a date just before the history takes the payment made then, not one from the first month. A bill's scheduled placeholder is not counted on top of the bill, a bill that is overdue and unpaid counts once in the first column, however many dates it missed, and a transfer bill to an account outside the forecast counts as money going out. On an account shared with you, the owner's bills stay in your average, since they aren't placed in your forecast, and their placeholders aren't counted on top. With a start day the rest of the running month is a column of its own, **October (rest)**, instead of being folded into November. That column gets what the same days of the months it learns from had coming in and going out, not a share of the month's average by days: most spending leaves in the days after the salary, and spread by days the last weeks of a month looked to end in the red. ([#457](https://github.com/otherworld-dev/Budget/issues/457)) Contributed by @saesch83 ([#472](https://github.com/otherworld-dev/Budget/pull/472)).

### Changed
- **The Forecast page is tidier.** The top row now has your current balance, the projected balance and the forecast confidence, which used to sit at the bottom of the page. The balance chart and **What If?** share one panel, and the chart shows just the balance, with each month's projected income and spending in its tooltip instead of on a second scale. The Savings Projection chart is gone, as it drew the same line as the balance chart and repeated figures shown elsewhere; the savings rate is now under the average monthly savings. Spending by Category lists the ten biggest categories with **Show all** for the rest, and the note at the top is a single line under the chart.
- **Translations.** German and French have new strings from the translators on Weblate.

### Fixed
- **The Uncategorized dashboard tile shows its count.** The tile stayed on "--" however many transactions had no category, as the count was fetched but never written into the tile. It now shows the same number as the Transactions list filtered to **Uncategorized**, including transactions in accounts shared with you, and updates each time the dashboard loads. Reported by @SGiersch ([#493](https://github.com/otherworld-dev/Budget/issues/493))
- **The Low Balance Alert tile works.** It also stayed on "--", as nothing ever filled it in and the threshold it was meant to alert on was never built. It now counts your open bank, savings, cash and investment accounts that are overdrawn, names the lowest one underneath, and lists them all when you hover over the number. Credit cards, loans and mortgages are left out, as their balance is what you owe. The tile's settings gear (shown when the dashboard is unlocked) has **Alert below balance**, so you can count accounts below an amount of your choosing instead of below zero. Each account is compared in its own currency.
- **The Runway tile's headline stays inside the tile.** The headline was kept on one line like the amounts on the other tiles, so a longer translation such as the German "Wird nicht aufgebraucht" ran past the edge of the tile. It now wraps onto a second line when it doesn't fit. Reported by @SGiersch ([#492](https://github.com/otherworld-dev/Budget/issues/492))
- **Transfers created through the API put the category on both sides.** A transfer sent to `POST /api/v1/transactions` with a `category_id` only filed the side in `account_id` under it, and the other side was left uncategorised. Both sides now get the category. When the other account belongs to someone who can't use that category, their side is still recorded, uncategorised, and the response says so in `counterpart_category_error`. Convert to transfer in the web UI is unchanged. Reported by @SGiersch ([#494](https://github.com/otherworld-dev/Budget/issues/494))
- **The forecast learns from complete months only.** A month its history only partly held counted as a whole one: bank sync fetches 90 days, so five days of September with the salary and hardly any spending made the average savings several times too high. An account that held money before its first transaction now only counts from its first complete month, give or take a weekend; the other accounts keep their history, so adding a savings account doesn't empty the forecast. With **Budget periods** chosen, the forecast learns from and projects budget periods. Contributed by @saesch83 ([#472](https://github.com/otherworld-dev/Budget/pull/472)).
- **A recurring income's payments are recognised in the forecast word by word.** A credit counted as the income's payment only when it held the pattern as one phrase, so a salary whose words the bank writes in another order was counted in the average and again on its date. Every word of the pattern now has to appear, in any order. Contributed by @saesch83 ([#472](https://github.com/otherworld-dev/Budget/pull/472)).
- **Income and bills with no account count in your forecast.** The forecast left them out whenever it was limited to the accounts you can see, which the web UI always does, so a yearly bonus entered without an account never appeared. They count when the forecast holds one of your own accounts. Contributed by @saesch83 ([#472](https://github.com/otherworld-dev/Budget/pull/472)).

## [3.4.0] - 2026-11-13

### Added
- **Runway: how long your money will last.** Six new dashboard tiles (off by default, under Forecasting) show the date your money runs out and the months left, both at your current spending and if you stick to your budgets, with the difference between the two and a chart of the total running down to zero. You choose which accounts count, and the average is taken over the last 1 to 12 full months, 3 by default. Known one-off amounts in the future, in or out, can be added as planned one-offs and are applied on their dates. A spend you have ticked **Exclude from forecast** on is kept out of the average, so a one-time purchase doesn't make the figure look worse than it is. Budget can also send you a notification when the run-out date moves a month or more earlier. This comes with the runway tiles, it is only checked once you have added one or chosen accounts for the runway, and it is checked once a month so the usual ups and downs of a month don't set it off. It can be switched off with **Runway alerts** in the notification settings. The same figures are available from the API at `GET /api/v1/runway`. The runway tile replaces the Burn Rate tile, which never showed a figure, so if you had that on your dashboard it will be gone. A credit card balance is already part of the total, so don't add paying it off as a one-off.
- **Enable Banking for bank sync.** Enable Banking is now a bank-sync provider next to GoCardless and SimpleFIN, and unlike GoCardless it can be used for your own accounts privately. You create an application in the Enable Banking control panel, enter its ID and private key once in Budget (they are stored encrypted and kept out of backups), and connect your banks from **Bank Sync**. The bank sends you back to `/apps/budget/bank-sync/callback`, which is the redirect URL to register for the application. A normal sync only reads the accounts you have mapped, to stay inside the banks' daily limits. Contributed by @saesch83 ([#454](https://github.com/otherworld-dev/Budget/pull/454))
- **Dashboard charts and reports can count budget periods.** With a **Budget Cycle Start Day** set, Settings has **Months in dashboard charts and reports**, with **Calendar months** (the default) or **Budget periods**. With budget periods and start day 26, a salary on 26 September counts towards October in the dashboard's trend and spending charts, the summary trend, cash flow by month and the category × month report, the same as on the Budget page. The report presets then cover whole budget periods, and a line under each chart names the start day. Exports and scheduled reports of those reports follow the choice; year-over-year and the digest stay on calendar months. Reported by @saesch83 ([#457](https://github.com/otherworld-dev/Budget/issues/457))
- **Bills no longer have to set budgets.** A category with no budget of its own takes the monthly total of its recurring bills and income as its budget, marked **auto** on the Budget page. **Budget categories from their bills** in Settings turns that off, so a category only has a budget when you set one. A parent you budget yourself then isn't topped up by its children's bills, setting a budget to 0 leaves the category with no budget, and a yearly bill no longer becomes a twelfth of itself every month. Bills, their reminders and payments work the same either way, and their spending still counts towards the parent's budget. It is on by default, so nothing changes until you switch it off. Requested by @EtienneLavanant ([#479](https://github.com/otherworld-dev/Budget/issues/479))
- **Macedonian denar (MKD).** MKD can now be picked as an account or default currency, shown as ден after the amount, with a daily exchange rate like the other currencies. Reported by @vlatkojordanov90 ([#476](https://github.com/otherworld-dev/Budget/issues/476))
- **The transactions CSV export names the attached receipts.** A **Receipts** column at the end of the export lists the file names of each transaction's receipts, separated by "; " if there are several, so an auditor can find the right invoice. The existing columns stay where they were. The names are the ones the files had when they were attached, and the column stays blank in an account someone has shared with you, as the receipts are the owner's. Reported by @malle214 ([#475](https://github.com/otherworld-dev/Budget/issues/475))
- **Find Duplicates pairs a bill's payment with the bank's row of it.** A payment a bill booked (by auto-pay or Mark Paid) and the bank's own row of the same payment have different dates and text, so the duplicate finder never put them together. It now lists them in a section of their own when the bank row is the same amount to the penny, a few days away and names the bill, with a **Merge** button. Merge keeps the bank row, with its date, text and cleared status, gives it the bill, its category, tags and splits, and deletes the booked payment. A bill still waiting for its payment is paid with the bank row instead.
- **The import preview shows which rows pay a bill.** Step 3 of the import has a **Matched to bills** count and a **Bill** badge on each matching row, and says how many rows could be the payment of more than one bill. Those rows are imported without a bill, to be matched from Find Duplicates or with **Link to bill**, rather than guessed at.
- **Bill payments the bank hasn't shown are listed on the Bills page.** In an account that takes statements or bank sync, a bill more than a week overdue with no payment found, and an auto-paid payment no bank row has turned up for in a week, are listed with **Mark Paid**, **Skip** and **Edit bill**, or **It went out** for an auto-paid one.
- **Budgets can be shown in the Bills Calendar.** A new calendar button on each expense budget on the Budget page puts that budget in **Reports > Bills Calendar** as estimated spending: its own row, marked Budget, with the month's share of the budget in every month, counted in the monthly totals, the chart, the CSV and PDF exports, and the bills calendar feed as an event on the 1st of each month. **Include budgeted spending** in the report turns them off again. Only a budget amount you set counts, so a category's bills are never counted twice, and budgets are left out when one account is picked, as a budget has no account. Requested by @TerjeTM ([#459](https://github.com/otherworld-dev/Budget/issues/459))
- **Promotional rates on credit cards and loans.** Credit cards, loans, mortgages and lines of credit have a **Promotional rate** group in the account form, with the rate (usually 0), the date it starts (today unless you change it) and the date it ends, and **Remove promotional rate** to take it off again. Until the end date the Debt Payoff plan charges the promotional rate and then the normal one, avalanche ranks your debts again each month by the rate in effect, and when the promotion ends the plan raises that debt's minimum if it no longer covers the interest. Accrued interest uses the promotional rate for the days inside the window without touching the rate history, so nothing needs changing when it ends. Budget sends a Nextcloud notification to the account owner 30 days before the end date, once, and again if you change the date. The account page shows "0% until 12 Mar 2027", or "ended" afterwards. If you already added a 0% entry to the rate history by hand for a promotion, delete it after setting the promotional rate, or interest stays at 0% after the end date.
- **Budget Breakdown tile settings.** The Budget Breakdown tile now has the same settings as Budget Progress: the date range (including the current budget period, which stays the default), one account or all of them, leaving out accounts shared with you, and top-level categories only. Requested by @TerjeTM ([#480](https://github.com/otherworld-dev/Budget/issues/480))

### Changed
- **Translations.** German is now fully translated, and French has a few new strings, from the translators on Weblate.

### Fixed
- **Imports match the bank's rows to bills with no auto-detect pattern.** A bill with no pattern was passed by on import, so the bank's row of a payment auto-pay or Mark Paid had already booked went in beside it and the money left the account twice, and a bill still waiting for its payment stayed overdue. Such a bill is now matched by its name: the bank row has to be in the bill's account, the same amount to the penny, within 5 days of the payment (**Settings > Import & Export > Bill match window**), and name the bill, so "Claude.ai" matches "ANTHROPIC* CLAUDE" and "Ee" matches "EE LIMITED" but not "COFFEE". The bank row then takes the booked payment's place, or pays the bill. A row that could be more than one payment is left for you. Bills with a pattern match as before.
- **Auto-pay books a payment as pending until the bank shows it.** In an account that takes statements or bank sync, auto-pay now books its payment as pending rather than cleared, still counted in the balance, and the bank's row replaces it as cleared when it comes in. An account you keep by hand still gets a cleared payment.
- **Reconciliation can be finished when everything is already reconciled.** The starting balance left out transactions already marked reconciled, either dated after the statement date on a first reconciliation or reconciled outside a reconciliation since the last one, and those can't be ticked, so the difference never reached zero and **Finish** stayed greyed out. The starting balance now includes them, and **Create adjustment** is offered when there is nothing left to tick. A reconciliation that is already stuck keeps its old starting balance, so cancel it and start again. Reported by @filug ([#473](https://github.com/otherworld-dev/Budget/issues/473))
- **Trend charts keep their last month.** The income vs. expenses trend stepped a month at a time from the start date, so a range like 26 July to 25 October lost October, and a range starting on 31 January skipped February. It now lists every month the range touches, in calendar mode too.
- **The dashboard's "% vs last month" compares like with like.** The income, expenses and cash flow tiles read the current period's calendar-month buckets, so with a start day the comparison was missing or compared two halves of one period. They now compare this budget period so far with the same number of days of the one before, up to and including its last day, so the 1st of the month no longer reads "down 100%" and 28 February is compared with 28 days of January, not all 31. Last-day fix contributed by @saesch83 ([#478](https://github.com/otherworld-dev/Budget/pull/478))
- **Receipt scanning reads the date the right way round.** A date printed as 08/11/2026 could come back as 11 August on a receipt in pounds, as the model picked the day and month order itself. Budget now asks for the date as printed and works out the order from the receipt's currency, or your default currency when the receipt doesn't show one, so it is 8 November in pounds or euros and 11 August in dollars. A date that could be either and gives no clue (a receipt in Canadian dollars) is left blank for you to fill in.
- **Bank sync shows what the bank sends as text.** The balance and currency in **Account Mappings** went into the page as they came from the bank provider, so a provider sending markup could run script in Budget. They are now shown as plain text, and the server only keeps a currency that is a three-letter code and a balance that is a number.
- **The bank authorization page opens safely.** The GoCardless authorization link now opens with no link back to the Budget window and no referrer, and the server refuses a link that isn't https before your browser sees it. The "click here to authorize" link is always shown, since the browser can no longer say whether the window opened.
- **A factory reset ends your bank connections at the provider.** Factory reset, clearing the sample data and purging a deleted user removed the bank connections from Budget but left the consent at GoCardless or Enable Banking running, as only **Disconnect** revoked it. They now revoke each connection once the data has gone. A provider that can't be reached is logged and never stops the reset.
- **Dashboard tiles scroll when their content doesn't fit.** Budget Breakdown, Top Spending Categories, Large Transactions and a dozen more of the optional tiles cut off whatever didn't fit, so a long budget list or a wide table lost its last rows and columns. They now scroll inside the tile, the same as Recent Transactions and Upcoming Bills. Reported by @TerjeTM ([#480](https://github.com/otherworld-dev/Budget/issues/480))
- **Budget Progress keeps the budget period when you pick an account.** The tile shows the current budget period until you choose a range, but its settings showed **Last 6 months**, and choosing only an account switched the tile to 6 months. The settings now show **Current budget period**, and picking an account keeps it.
- **Bank sync errors no longer put credentials in the log.** A failed connect, sync or bank list logged the error with its stack trace, and on PHP 8.1 that trace can hold the decrypted bank credentials. These errors are now logged with their type and message only. The message you see is the same as before.

## [3.3.0] - 2026-11-01

### Added
- **Category Details can show calendar months.** With a **Budget Cycle Start Day** set, the **Monthly Spending** chart has a choice of **Budget periods** or **Calendar months**. Budget periods stay the default, so the bars match your budgets; calendar months put a purchase on 26 September in the September bar, for reading the chart as history. **This Month** and the trend follow the choice, which is remembered in your browser. Reported by @TerjeTM ([#447](https://github.com/otherworld-dev/Budget/issues/447))
- **The API says which transactions have a receipt.** Transactions in the v1 API now carry `has_receipt`, so a client can mark the ones with a receipt without asking for each transaction's receipts in turn. It is read for a whole page at once, and it is `null` on a transaction in an account shared with you, where receipts stay the owner's. Reported by @SGiersch ([#455](https://github.com/otherworld-dev/Budget/issues/455))

### Changed
- **Translations.** German and French have been updated from Weblate.

### Fixed
- **Rules can add category tags.** The **Add Tags** action only offered your global tags, because the Rules page never loaded the category tag sets. It now lists every category's tag sets, each named with its category. A rule matches rows in any category, so a category tag is added only to rows in its own category, and the rule's other tags still land on the rest; before, one tag that didn't fit a row stopped the rule tagging that row at all. **Merge with existing tags** also kept nothing when rules were run on existing transactions, so it replaced the row's tags; it now keeps them. Reported by @micha-83 ([#452](https://github.com/otherworld-dev/Budget/issues/452))
- **CSV debits import when the row leaves its empty cells off.** Some banks, Fortuneo among them, write each CSV row only up to its last filled cell, so with separate debit and credit columns a debit row is a cell shorter than the header. Those rows were taken for heading lines and skipped, so only the credits imported. They now import, show in the preview, and a statement with only debits keeps its header. Reported by @adrien-github ([#462](https://github.com/otherworld-dev/Budget/issues/462))
- **Receipt scanning works with current Claude models.** The request to the receipt reader no longer sets a temperature, which newer Claude models refuse with "temperature is deprecated for this model" (OpenAI's reasoning models refuse it too). Each model now reads receipts at its own default setting, and any model id you type is sent as-is. Reported by @scottws70 ([#453](https://github.com/otherworld-dev/Budget/issues/453))
- **Forecast scenario history is right at the end of the month.** On the 29th to 31st the past-balance history behind forecast scenarios counted the current month twice and dropped the month before it. Months are now stepped from the 1st.
- **Tags on a new transfer are saved.** Tags picked in the transaction form when creating a transfer were dropped, so neither side was tagged and a savings goal linked to that tag never counted the transfer. Both sides now get the tags, and the goal counts the transfer once, on the savings side. Reported by @TerjeTM ([#438](https://github.com/otherworld-dev/Budget/issues/438))

### Security
- **Unlinking a transfer needs write access to both sides.** Unlinking clears the link on both transactions, but only the one being unlinked was checked, so someone you shared one account with could unlink a transfer whose other side sits in an account you never shared with them. Amounts were never changed. Unlinking now needs write access to both accounts, as linking already did. ([GHSA-c2qv-6p3r-hjc7](https://github.com/otherworld-dev/Budget/security/advisories/GHSA-c2qv-6p3r-hjc7))

## [3.2.0] - 2026-10-27

### Added
- **Download a receipt through the API.** `GET /transactions/{id}/receipts/{attachmentId}/download` returns the receipt file itself, with its type and name, so a client can show the image or open the PDF without knowing where the user's receipts folder is. Owner-only like the other receipt calls, and a deleted file is a `404`. Reported by @SGiersch ([#436](https://github.com/otherworld-dev/Budget/issues/436))
- **Receipt items come back categorised by your rules.** When a scanned receipt is split into one line per item, each line now gets the category from your own rules that match the item's text, so a rule for "dog treats" files that line under Pets. Lines no rule matches stay uncategorised for you to set. Picking a category on a line shows **Remember**, which saves a rule for that item so the next receipt with it is filled in for you. Remembered items are ordinary rules in the **Receipt items** group on the Rules page, and they never touch bank statement imports. Nothing extra is sent to the receipt reader: the matching happens on your server. The v1 API's receipt draft carries the same suggestion on each line item. Reported by @micha-83 ([#444](https://github.com/otherworld-dev/Budget/issues/444))
- **Pick an icon for a category.** The category form has an **Icon** picker with around 60 icons (home, bills, food, transport, health, pets, savings and more), shown on the category's colour as you choose. Only the default categories had icons before, and most of them drew an empty circle because they named icons Nextcloud doesn't have; those now show too. Reported by @bzielinskib ([#440](https://github.com/otherworld-dev/Budget/issues/440))
- **Monero (XMR).** XMR is in the currency list for accounts, with its rate updated daily from CoinGecko like the other cryptocurrencies, so XMR balances convert to your base currency without a manual rate. Amounts are kept to 8 decimal places. ([#445](https://github.com/otherworld-dev/Budget/issues/445))
- **Ignore a duplicate in Repair Data.** Each row under Duplicate Auto-Generated Transactions has an **Ignore** button for a payment you have checked and want to keep, such as an old double your balance already allows for. It then stops being listed or counted, is never deleted, and goes under the ignored rows at the bottom, where **Stop ignoring** brings it back. Until now the same rows came back on every scan. ([#399](https://github.com/otherworld-dev/Budget/issues/399))

### Changed
- **Translations.** German and French have been updated from Weblate.
- **Category Details says when its bars are budget months.** With a **Budget Cycle Start Day** set, each bar of **Monthly Spending** covers a budget month, so with the 25th the October bar runs from 25 September to 24 October, but nothing said so and a September purchase seemed to land in the wrong month. A line under the chart now names the start day, hovering a bar shows its dates, and **This Month** reads **This Period** (#447).
- **The savings goal form explains linked tags.** A line under **Linked Tag** says how tagged transactions, bills and transfers count: money in adds to the goal, money out takes it away, a transfer between your accounts counts once on the savings side, and a linked account limits it to that account. Reported by @TerjeTM ([#438](https://github.com/otherworld-dev/Budget/issues/438))

### Removed
- **The unused `POST /api/import/execute` call.** It was a leftover stub: it answered "Import completed successfully" for any import id without saving anything. Nothing in the app used it, since imports go through `/api/import/process`, so it now returns `404` and can't report an import that never happened. Reported by @rapmost2o ([#448](https://github.com/otherworld-dev/Budget/issues/448))

### Fixed
- **Amount boxes take a decimal comma.** `12,50` now works in every amount box, including the Transactions amount filter, on any browser; Safari used to treat it as empty (#442). Thousands separators work in either style (`1.250,50` or `1,250.50`), and the box tidies what you type into a plain `1250.50` as you go.
- **Receipt scans suggest a category from rules made in the rule builder.** The suggestion only understood rules made in older versions, so a rule created in today's rule builder never set the category on a scanned receipt. ([#444](https://github.com/otherworld-dev/Budget/issues/444))
- **The API says why a receipt couldn't be attached.** A photo sent with a new transaction that couldn't be saved only came back as a general `photo_error`. It now also carries a `photo_error_code`, and `POST /transactions/{id}/receipts` answers with an `error_code` (`403` when Files refuses the write). The usual cause is an app password with **Allow filesystem access** switched off in Settings → Security: it can record transactions but can't save files, and the error now says so. Reported by @SGiersch ([#437](https://github.com/otherworld-dev/Budget/issues/437))
- **The report summary counts both ends of its date range.** `GET /api/reports/summary` includes transactions on the start and end dates, but `period.days` left one of them out, so 1-30 September came back as 29 days and `averageDaily` was divided by 29. It now counts every date in the range, and a daylight-saving change inside it no longer leaves a fraction of a day. Reported by @rapmost2o ([#449](https://github.com/otherworld-dev/Budget/issues/449))

### Security
- **DOMPurify updated to 3.4.17.** The HTML sanitiser that Nextcloud's translation library bundles into the app was 3.3.3, inside the affected range of several published DOMPurify advisories. No way to exploit them through Budget was found (the app uses it only with default settings, on translated strings), but the bundle now carries the current release, and a test pins the sanitising of translated strings. Reported by @rapmost2o ([#450](https://github.com/otherworld-dev/Budget/issues/450))

## [3.1.0] - 2026-10-21

### Added
- **Colour settings for money in and money out.** Settings has a new Colours section with a colour-blind friendly preset (blue and orange) or your own colours, picked separately for the light and dark theme. They are used across amounts, budget bars, charts and PDF exports, and each person sets their own. Default keeps the colours as they are now. Reported by @trucks192 ([#432](https://github.com/otherworld-dev/Budget/issues/432))
- **Link a transaction to a bill.** A transaction's menu has **Link to bill…**, which files it as one of the bill's payments without moving the bill's due date, so a payment you typed in yourself, or one left behind by a bill you deleted and set up again, shows in Bills by Month. Bills with the same name are listed with their dates, and the ones matching the amount come first. **Unlink from bill** takes it off again, apart from the bill's latest payment, which Mark Unpaid on the bill undoes. Only money going out of the bill's own account can be linked. Reported by @TerjeTM ([#399](https://github.com/otherworld-dev/Budget/issues/399))

### Changed
- **Translations.** German and French have been updated from Weblate, and the Italian translation has grown from a handful of strings to about 300.
- **A transfer whose other side was deleted counts as spending until it is linked again.** An older version could delete one side of a transfer and leave the other pointing at it. Updating lets go of the missing side, so the one left can be matched to its other side again, and until it is, reports count it like any other payment.

### Fixed
- **The amber warning dot on accounts shows its colour.** A Nextcloud style overrode it, so the dot beside an account with a warning, and the one on the account's own page, came out as a faint tint and, on the account page, a rounded square. Both now show the full warning colour as a round dot.
- **Switching a paid bill to One-Time keeps it paid.** A Custom or monthly bill switched to One-Time on a date it had already paid came back overdue with Mark Paid, and pressing it paid the bill a second time. It now stays paid, Mark Unpaid still works on it, and its reminders are taken down. Recurring income switched the same way stays received. A one-time date after the occurrence the last payment paid, such as a final invoice, is still due. Reported by @TerjeTM ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **Mark Paid asks before paying something twice.** When a bill already has a payment for the date it is due, Mark Paid says so before anything else and offers **Use that payment**, which marks it paid on that payment's date without recording anything new, or **Record another payment**. Mark Received does the same for income. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **A double click can't pay a bill twice.** Two clicks on Mark Paid, Skip or Mark Received that arrived together both went through, booking the payment twice and moving the bill on by two dates. Only the first one counts now, the buttons are disabled while it runs, and a Skip names the date the page showed. A double click no longer answers the dialog it opens either, nor changes the choice in it, and Enter in a question such as Mark Unpaid no longer goes ahead once a stray click has moved the focus off its buttons. When one of these buttons is refused, for instance in a tab left open since the bill was paid, the list reloads to show where the bill is now. Undo after a Skip only puts back a date the bill was due on. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **Paid Custom bills stay paid until their next date.** A Custom bill paid for its month showed Mark Paid again 31 days later, which paid the next year's date. Its row now goes by its own months, and a one-time bill no longer shows a "next due" date. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **Income received a day early is no longer waiting for it.** Before 3.0, Mark Received on money that came in before its expected date recorded it but left the income expecting it, so the Income page showed it overdue and Mark Received recorded it again. Updating moves those on to their next date, and Repair Data lists any a restored backup brings back under **Income Received Early but Still Expected**. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **Repair Data finds more payments recorded twice.** Older versions could book a bill's payment twice when a pre-booked transaction went through on its date and the bill was then marked paid. Repair Data now also finds these when the bill is a transfer (both sides are removed together, and only where you can change both accounts), when the bill has since been deleted, when its amount changed between the two, and on a bill usually paid a few days early. For a one-time bill paid twice it offers the newer payment and keeps the bill paid on the older one. Nothing is ticked for you. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **Importing a CSV again with different columns doesn't add it twice.** A row only counted as already imported when the columns were mapped the same way, so mapping the description to two columns the second time brought the whole file in again. A line that matches a row an earlier import put in the account is now shown as a duplicate, while new lines from a later statement still come in. This also works when one of your import rules set the row's payee, or a rule or you changed its description, reference or payee since. The app now keeps the payee each transaction was imported with, so a payee you edit by hand after updating doesn't make the row come in again. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **Bills by Month shows what was paid when.** Each payment stays in the month it was paid, so a payment made twice no longer pushes into the next month and makes that one look paid twice. A due date paid more than once shows how many times, and hovering a month lists each payment, its date and the due date it paid. A payment you link to a bill for the date it is due next pays that date, rather than showing as a second payment of the one before, and a payment made in December for a date in January, or the other way round, counts in one year only. A month a bill paid twice within a few days still shows 2× after the bill is switched to One-Time. Months the bill moved past with no payment recorded are no longer drawn crossed out like paid ones, and no longer count towards Monthly Totals, which now add up what was paid and what is still due. A bill that was paid this year and has since stopped stays under Active Only. The CSV and PDF export print what each month shows, where before they printed the bill's amount in every month. The month boxes count only the bills in their total. Reported by @TerjeTM ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **A transaction with a vendor and no description can be edited.** Mark Paid and Mark Received record their transaction with the bill's or income's name as the vendor and no description, and the edit form wouldn't save a change to one, such as a new date. A description is now only needed when there is no vendor. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **A description or vendor cut short in the transactions list shows in full when you hover it**, as does the reference under it, in the Transactions list and in an account's register. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **Overdue income stands out on the Income page.** It now has the same red marker and edge as an overdue bill, and completed or inactive income looks like a paid bill. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **Repair Data is easier to read.** Its counts are readable in the light theme, each tick sits on its line at a normal size, dates and amounts no longer break across lines, and a payment with no vendor goes by its description or its bill's name instead of (unnamed). ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **The Strong match badge in Mark Paid's dialog is readable in the light theme.**
- **The hints on the import's Map Columns step are no longer red.** The hints under Date, Amount and Description looked like errors, and those fields sat slightly out of line with the rest.
- **A skipped date no longer reads as paid.** After Skip, a bill, transfer or income showed its last payment with a Paid or Received badge and no buttons until its next date came round. It now shows the date it is next due. Undo after a Skip also brings Mark Unpaid back for the payment before it. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **Bills by Month keeps its own settings.** The general Generate Report button set its year and account back to this year and All Accounts, and the period, account and tag filters that don't apply to it are now hidden while it is shown. The heatmap draws as soon as you switch to it, its figures are readable on the darkest months, and the bill names stay in view when the table scrolls sideways. In the CSV and PDF export the Amount column is formatted like the months, a row of several invoices with different amounts leaves it blank, and long names stay inside their column. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **The import's review step says more.** It shows the payee when one is mapped, counts against the whole file ("Showing 50 of 1000"), shows Uncategorized for a row a rule touched without setting a category, and Show uncategorized hides those rows too. The message afterwards uses the right plurals. On Map Columns the hints are small grey text with room under them. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **The transactions list keeps its Description column on a laptop screen.** With an account picked, the column shrank to nothing at 1280px and below, and in an account's register at 1024px. It now keeps room for the text and the table scrolls sideways instead, with the actions column, the page controls and the category and tag pickers staying in view, and the column headings stay at the top of a long list. In those pickers Escape now leaves the transaction as it was, where it saved the choice anyway, and the tag picker can be used from the keyboard. On a phone the filters stay inside their panel. An account's register can be sorted by Date, Description or Amount from its headings, which looked sortable but did nothing, and a click on them no longer re-sorts the Transactions list instead. Untick Balance in the column settings to give the description more room, which did nothing before. In the register the reference sits on its own line under the description, the Balance column fits its amount, and long category names end with an ellipsis. The search box filters as you type. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **Easier to read in more places.** Due Soon, Expected Soon and Paid badges, Mark Paid under the pointer, Mark Received in the dark theme, the calendar icon before dates, the required-field asterisks in the transaction and import dialogs and the ticked option in the payment dialogs were all faint, and now meet the usual contrast level in both themes. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **Dialogs put their close button on the title row** instead of a box on a row of its own, and Repair Data keeps Close and Fix Selected Issues in view while its list scrolls. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **Bills and income still due come first.** Paid one-time bills and finished income were listed above everything else on some databases. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **On a narrow screen the menu button gets out of the way** while you scroll down, and comes back when you scroll up. It covered whatever passed under it. ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **After Mark Paid from the keyboard, focus stays on the bill** instead of going back to the top of the page. ([#399](https://github.com/otherworld-dev/Budget/issues/399))

## [3.0.0] - 2026-10-15

The first release of Budget out of beta. Alongside the changes below there is now an Android app, Budget Companion, on [Google Play](https://play.google.com/store/apps/details?id=dev.otherworld.budget).

### Added
- **The API can set a transaction's tags.** `POST` and `PATCH /api/v1/transactions` take `tag_ids`, with the same rules as the web UI: on your own account your global tags and the tags of the transaction's category, and on an account shared with you the owner's tags of the categories they share with you, which `GET /api/v1/tags` now lists as well. An edit's `tag_ids` replaces the whole set, a tag already on the transaction can always be sent back, and tags of the owner's that you can't use are left on. Changing a transaction's tags also moves its `updated_at`, and the response carries the new one, while sending back the tags it already has changes nothing. A tag that can't be used refuses an edit, while a new transaction is still recorded and the response says why in `tags_error`. `GET /api/v1/capabilities` gains `tag_ids_available`. Suggested by @SGiersch ([#420](https://github.com/otherworld-dev/Budget/discussions/420))
- **The API can read tags, filter the transaction list further, record transfers and mark a transaction reconciled.** Every transaction now carries its `tags`, an empty list when it has none, and `GET /api/v1/tags` lists your tags, each with the tag set and category it belongs to, as a category tag can only be put on a transaction in that category. `GET /api/v1/transactions` takes `type`, `status`, `reconciled`, `uncategorized`, `tagId`, `amountMin` and `amountMax`, and a value it cannot read is refused instead of ignored. `uncategorized=true` lists the transactions with no category, and `uncategorized=false` the rest, those with a category and split ones. `POST /api/v1/transactions` takes `transfer_account_id`, which records both sides of a transfer between two open accounts in the same currency and links them. The two are recorded together or not at all, so a transfer is never left with one side missing. `POST` and `DELETE /api/v1/transactions/{id}/reconcile` mark a transaction reconciled or unreconciled, the same as in the web UI; a transaction dated in the future can't be reconciled. `GET /api/v1/capabilities` gains `tags_available`, `reconcile_available` and `transfers_available`, and `transaction_filters`, which names every filter the list takes, for a client to check first, as an older server ignores a filter or a field it does not know. All of these are additions. Tags suggested by @SGiersch ([#420](https://github.com/otherworld-dev/Budget/discussions/420))
- **The API says when an account was last reconciled.** Each account in `GET /api/v1/accounts` gains `last_reconciled_at`, the time a reconciliation of it was last completed, in the same format as `updated_at`. It is `null` for an account that has never been reconciled. Suggested by @SGiersch ([#427](https://github.com/otherworld-dev/Budget/issues/427))
- **An import folder.** Pick a folder in your Files under Settings, add a subfolder for each account, and a statement dropped into one is imported in the background, with no column mapping to do. Each subfolder is tied to one of your own accounts and, for CSV and spreadsheet statements, one of your saved import templates; OFX, QIF and camt files need no template. The file is then moved into an **Imported** folder beside it and you get a notification saying how many transactions came in and how many were already there. A file that can't be imported goes into **Failed** with the reason: columns the template expects that the file doesn't have, a file type that isn't a statement, or a batch that looks the wrong way round (income as spending), which is left for you to check on the Import page as an import can't be undone. Share a subfolder the usual Nextcloud way and other people can drop their statements in without opening Budget; the folder has to be in your own Files, not on external storage and not one somebody shared with you. Every row goes into the subfolder's own account: an Account column in the template is not used here, and a statement with transactions for several accounts, or in a different currency from the subfolder's account, goes into **Failed** to be imported from the Import page, where you choose the account for each. An account the file has no transactions for doesn't count, so a bank's file of all your accounts where only one had anything imports as normal. Files that are already in a subfolder when you add it, or when you move the import folder somewhere else, are left where they are until they change: save a new statement over one of them and it is imported like any other. Restoring a backup leaves the files already in the restored import folders alone too, and says how many. A file that stops Budget while it is being read is set aside in **Failed** the next time round rather than tried again, so one bad file can't hold up the import folders of everyone else on the server. It is checked every 15 minutes, and **Check now** does it straight away. A subfolder can instead **hold its files for review**: each one waits, you get a notification, and the Import page lists it under **Waiting for review**, where **Review** opens it in the usual import steps with the subfolder's template and account already chosen and **Skip** moves it to a Skipped folder. An account can't be closed while an import folder still posts into it. Suggested by @belze-bu ([#425](https://github.com/otherworld-dev/Budget/issues/425))
- **Import Excel and LibreOffice spreadsheets.** Some banks only export a statement as `.xls` or `.xlsx`, which meant opening it and saving it as CSV first. Those files, and `.ods`, can now be picked on the import screen as they are. The sheet with the statement on it is read like a CSV, passing over a cover sheet or an account overview and any hidden sheets, so column mapping, saved templates, rules and duplicate checks work the same, and the bank's lines above the table (account holder, period and so on) are skipped. Dates are read from the cell itself rather than from how the spreadsheet displays them, so a date can't come out with the day and month swapped. An "XLS" that is really a web page saved by the bank works too. So does a CSV or tab-separated file saved with an `.xls` name. Suggested by @belze-bu ([#424](https://github.com/otherworld-dev/Budget/issues/424))
- **Spending by Category can leave categories out.** Its settings now list your expense categories with a tick next to each, and unticking one takes it off that tile, along with its subcategories. The total and percentages cover what is left so they still add up to 100%, and a line under the total says how many categories are hidden. It only affects that tile, so reports and the other totals still count them, and duplicated tiles each keep their own list ([#413](https://github.com/otherworld-dev/Budget/issues/413))
- **The Upcoming Bills tile can keep long-overdue bills.** The tile leaves out bills more than a week overdue so it doesn't fill up with old ones. Its settings now have **Show bills overdue for more than a week** to keep them, which is how the Bills page and the Android app list them.
- **Recurring income can be skipped.** Bills and transfers have a **Skip** button, however the Income page did not, so the only way past a payment that was not coming this time was to mark it received, which records a receipt that never happened. The Income page now has the same **Skip**: the expected date moves on one cycle without marking anything received or creating a transaction, and **Undo** in the notification that appears puts the old date back. Suggested by @SGiersch ([#396](https://github.com/otherworld-dev/Budget/issues/396))
- **Import from Firefly III, YNAB, Actual Budget, Mint and Monarch Money.** Pick the app under Import Format and upload its export. Each account in the file is matched to one of yours by name or created, categories are created as needed (YNAB and Actual category groups become parent categories), reusing the one you already have with the same name even when it is a subcategory, such as Groceries under Food, and tags come across as well. Both sides of a transfer between two of your accounts are imported and linked, so they don't count as income or spending, and a Firefly III transfer between accounts in two currencies uses each side's own amount and currency. Importing the same export again adds nothing, even when you had brought it in before as a plain CSV with your own column mapping, as the rows already there show as duplicates. A row only counts as one of those when its date, amount and description or payee match, whatever order the file lists them in, so a different purchase that only shares a memo is still imported. A CSV whose columns match one of these apps is recognised when it is uploaded, and **Switching from another app?** on the import screen says where each app keeps its export. Tab-separated `.tsv` files can be imported too, which is what YNAB exports for currencies with a comma decimal.
- **Ready to Assign on the Budget page.** A new card shows the month's income less what the month's budgets give out, so you can see whether there is money still waiting for a budget or whether the budgets promise more than came in. It follows the month you pick. Amounts carried over by envelope budgets are left out, as that money was assigned from an earlier month's income.
- **A getting started checklist.** A new user used to land on a dashboard of empty tiles. They now get five steps (currency, default categories, an account, a statement or bank connection, and a first budget) which tick themselves off as they go, and the tiles come back once it is finished or dismissed. Anyone who already has data never sees it.
- **Try Budget with sample data.** An empty budget can be filled with sample accounts, transactions, bills and budgets from the checklist. A banner marks it as sample data on every page, and **Clear sample data** removes everything again while keeping your settings. `occ budget:seed-demo` uses the same data, now dated relative to today.
- **Reordering without dragging.** Categories can be moved with Alt+Up and Alt+Down, Alt+Right makes one a subcategory of the one above and Alt+Left moves it back out a level. On the unlocked dashboard each tile has Move earlier and Move later, and the accounts tile settings have Move up and Move down.
- **An account's transaction list works on a phone.** It shows as two-line cards like the main Transactions page, and tapping one opens it for editing.
- **Future transactions show the balance they will leave.** In an account's transaction list a scheduled transaction (a bill, income or transfer booked ahead, or anything dated after today) had an empty balance column. It now shows what the balance will be once it and the scheduled transactions before it have gone through, in smaller grey text so it isn't mistaken for money already there, and in red if it would take the account below zero. The Projected Balance at the top of the account page, which wasn't showing, now appears when it differs from today's balance. Suggested by @facluz ([#414](https://github.com/otherworld-dev/Budget/issues/414))
- **A notification when someone adds a receipt to your transaction.** A receipt photo added by someone you share an account with is saved in your Files, so you now get a Nextcloud notification saying who added it.
- **A Full control permission for sharing.** Categories, Bills, Recurring Income, Savings Goals and Projects now have a third permission next to Read only and Read & Write. For bills, recurring income, savings goals and projects it lets the other person delete them as well as edit them. For categories it lets them change what Read & Write keeps with you, the type, parent, budget and report settings, and add subcategories, including moving categories around within your tree. A subcategory they add under one of your categories is yours, so it shows in the right place for both of you, and it is shared back to them automatically. Deleting a category stays with you, with one exception: they can delete a subcategory they added themselves while nothing uses it. On the Budget page a shared category now shows your budget for the month, including your adjustment for that month and your envelope carry-over, where before it only showed the category's plain budget. With Full control the other person can change it there too, and the change goes where yours would, into your adjustment if you made one for that month. Without Full control those controls are read-only, where before they looked editable and failed on save. Accounts and Import Rules keep Read only and Read & Write. Follows on from [#402](https://github.com/otherworld-dev/Budget/issues/402)
- **Find the person to share with by typing their name.** The share form and the shared-expense contact form search Nextcloud users as you type a name, user ID or email, so they still work on servers that hide the full user list.
- **Rules can tidy up text.** Three new rule actions work on the description, vendor, reference or notes. **Change Case** switches a field to UPPERCASE, lowercase, Title Case or Sentence case, **Replace Text** swaps one piece of text for another, and **Regex Replace** runs a regular expression over one field and writes the result into the same field or a different one, so a long bank description can be split out into a vendor and a reference, for example. `$1` in the replacement puts back what the first bracketed group matched. A regex that doesn't match leaves the target field alone, and it counts letters rather than bytes, so cutting text to a length never splits a letter such as "ü" in two. Contributed by @saviq-work ([#406](https://github.com/otherworld-dev/Budget/pull/406))
- **The API can show balances, what is left of the budget and the bills due, so a phone app can check as well as capture.** `GET /api/v1/budget/status` gives each budgeted category and the totals for a month, with the same figures the Budget page shows (every figure is the month's, with a weekly, quarterly or yearly budget counted as its share of the month, and `period_to_date` gives a quarterly or yearly budget's quarter or year so far), and `GET /api/v1/bills/upcoming` lists the bills that are overdue or due in the next 14 days (or however many `days` you ask for). Both include categories and bills someone has shared with you. A transaction now says which transaction is the other side of a transfer and lists the parts of a split one, where before a split came through as one uncategorised amount, and `GET /api/v1/transactions/{id}/splits` returns just the parts (none once a transaction is no longer split). `GET /api/v1/transactions/recent` gains the account, the category and a `type`, so a client can tell money in from money out. A shared account's balance in `GET /api/v1/accounts` is now as of today and converted to your base currency like your own accounts, as it used to count future-dated transactions. `GET /api/v1/capabilities` gains `check_available` for a client to check before using any of this. All of these are additions, with one change: a transaction always has a `splits` list now, empty when it isn't split, so to tell whether splits sent with a new transaction were accepted, check `splits_error` ([#407](https://github.com/otherworld-dev/Budget/issues/407), [#408](https://github.com/otherworld-dev/Budget/issues/408))
- **The API can edit and delete transactions.** `PATCH /api/v1/transactions/{id}` changes only the fields you send, `DELETE /api/v1/transactions/{id}` deletes one and `DELETE /api/v1/transactions/{id}/splits` undoes a split. They work the same way as the web UI, so balances are recalculated and a split's parts are rescaled when its amount changes. Where the web UI warns first, the API refuses with a 409 and an `error_code` instead: changing the amount, type or date of one side of a transfer, changing them on a reconciled transaction without `confirm_reconciled`, and giving a split transaction a category. Deleting one side of a transfer leaves the other as a plain transaction and returns its id. Splitting a transaction in an account shared with you also works over the API now, where it used to answer 404. `GET /api/v1/capabilities` gains `edit_available` for a client to check first. A negative amount is refused with `invalid_amount` when recording or editing a transaction, as it saved the transaction the wrong way round, and accounts and categories now include an `owner`, so an app can offer only the categories that work for an account shared with you. Splitting a transaction reports problems in the same `error` format as the other calls. Suggested by @SGiersch ([#412](https://github.com/otherworld-dev/Budget/discussions/412))
- **`occ budget:purge-deleted-users` clears up after users deleted before this version.** Deleting a Nextcloud user used to leave their Budget data behind, and this version removes it when the user is deleted, so the command is for anyone deleted before the update. Run on its own it lists what each deleted user left, table by table, without changing anything, and `--force` removes it. `--user` limits it to the users you name, and a user who exists is always left alone. A user from an external backend such as LDAP can look deleted while that backend is unreachable, so check the list before using `--force`.
- **Quick Add can take a receipt.** The Quick Add page has an **Upload receipt** button at the top of the form, which on a phone offers the camera as well as your photos and files, and the receipt is attached when you save. Before, a receipt meant saving the transaction and then opening it again in Budget to attach the photo. When your administrator has set up receipt scanning, **Read receipt** fills in the date, amount, description, vendor and category from the photo for you to check, the same as the Add Transaction dialog. The photo is only sent to be read when you press it, as receipt scanning can be a paid service away from your server. Receipts can only be attached in your own accounts, so with an account someone shared with you the page says so before you save. If the transaction saves but the receipt doesn't upload, the page says that too, so it isn't entered twice. Suggested by @rajbps ([#419](https://github.com/otherworld-dev/Budget/issues/419))

### Changed
- **Translations.** German and French have been updated from Weblate, and an Italian translation has been started.
- **Weekly, quarterly and yearly budgets are measured over the month on the Budget page.** A weekly budget was measured over the week holding the 15th, so early in the month a gym budget of £20 a week showed nothing spent while the budget alerts showed this week's £10, and a yearly budget counted the whole year's spending, so a £400 car service in June sat in every later month's Spent card and left Remaining £400 short. Every category now counts the month's spending against its budget's share of the month (a weekly budget times 52 over 12, a third of a quarterly one, a twelfth of a yearly one), which is what Total budgeted already counted, and a parent adds its subcategories' budgets the same way. A quarterly or yearly category also shows how much of its quarter or year has gone, such as "£400.00 of £1,200.00 this year", and a budget set for another period shows its monthly share under the amount. The dashboard's Budget Progress and Budget Breakdown tiles and the budget export count budgets the same way, so on the current month they match the Budget page, where they compared a yearly £1,200 car budget, all of it, with one month's spending. Over a longer or shorter range each budget counts for the months the range covers, so a monthly £400 is £1,200 over three months and a yearly £1,200 is £300.
- **Arranging the dashboard works on a phone.** With the dashboard unlocked, each tile's toolbar (size, move, settings, hide) sat on top of the tile's title, so on a phone, where it never hides, titles were cut down to "Upco…" and it was hard to tell which settings button belonged to which tile. On touch screens the toolbar is now a strip across the top of the tile with the title under it. Tiles are reordered there with the toolbar's arrows rather than by dragging, so a swipe over a tile scrolls the page instead of being taken as a drag. Moving or resizing a tile on a phone leaves the layout you arranged on a wider screen as it was, as the phone keeps its own order. On screens narrower than 1200px a summary tile at the top (Net Worth, Income and so on) now moves straight away when moved by arrow or by dragging, where before the new order only showed after a reload. **Add Tiles** no longer sits under the Nextcloud menu button on a phone either.
- **On a phone, opening a transaction no longer brings up the keyboard.** Its form put the cursor in Amount, so the keyboard covered half of it when you only wanted to look. Adding a transaction still starts in Amount.
- **The Upcoming Bills tile shows bills shared with you.** It used to list only your own bills, while the Bills page and the Android app included shared ones. Shared bills now appear there too, and the tile's settings have **Exclude shared bills** to leave them out.
- **Deleting a shared bill, transfer or recurring income needs Full control.** Read & Write on bills, recurring transfers and recurring income used to let the other person delete them, unlike savings goals and projects, where only the owner could. Read & Write now means edit everywhere and Full control means edit and delete, so someone you shared bills or income with at Read & Write can no longer delete them. Set the section to **Full control** in the share's settings to give that back.
- **The sidebar matches the other Nextcloud apps.** The menu used its own taller rows, 44px high with a pill-shaped highlight, so it looked noticeably bulkier next to Files and the rest of Nextcloud and fewer pages fitted on screen before it had to scroll. It now uses Nextcloud's own sizes, 34px rows with the same spacing, text size and rounded corners, and the page you are on is shown the way Nextcloud 35 shows it, a light tint with a bar down the left side, in place of the solid blue fill. The search box and **Tools & Settings** have been brought in line as well, and the **Tools & Settings** label now lines up with the items under it.
- **The Transactions page works on a phone.** At phone width the table only had room for three columns, so it dropped the description and cut the amount off at the edge of the screen. Each transaction is now a two-line card, with the description and amount on the first line and the date, category and account under them. Tapping a card opens it in the edit form, as editing one small field in place is fiddly on a phone. On any screen size, Reconcile, Find Duplicates, Match All and Export have moved into a **⋯** menu beside **Add Transaction** so the buttons fit on one line next to the title, and the **⋮** menu on each row is a list with names instead of a strip of unlabelled icons. **Delete** is in that menu now rather than sitting on every row.
- **Amounts show a + or - sign.** The transactions table told income and spending apart by colour alone, which doesn't work for colour-blind users and was hard to read on the dark theme. Red and green amounts also use lighter shades on the dark theme.
- **Adding a transaction takes fewer clicks.** The form used to open on an empty "Choose transaction type" and "Choose an account", both required. It now starts on Expense, with Expense, Income and Transfer as three buttons, and picks the account the list is filtered to, or failing that the last account you saved a transaction to, or your only open account. The cursor starts in Amount and the date picker no longer pops open over the form. Receipts, notes and **Exclude from forecast** are under **More options**, which opens by itself when the transaction already uses them or when receipt scanning is set up.
- **Settings are saved as you change them.** There was one **Save Changes** button at the top of an eleven-section page, so a change near the bottom was easy to leave unsaved. Each setting is now saved as soon as it is changed, with a short "Saved" beside it (changing one several times in quick succession saves the last choice), and a row of buttons at the top jumps to each section. **Reset All to Defaults** has moved into the Danger Zone, away from where Save used to be.
- **The dashboard is less cluttered.** The "Dashboard is locked" line has gone, leaving the page title and a lock button, and the Pension and Assets cards are hidden while you have no pensions or assets. Tiles with nothing to show yet, such as Upcoming Bills with no bills, take half their height, and go back to full size once there is something in them or when the dashboard is unlocked to rearrange it. The saved layout is not touched by any of this. On a phone the summary cards sit two to a row, where before they filled the whole first screen. Recent Transactions shows five rows by default, which is what its settings already said it did, so neither it nor Spending by Category scrolls inside the page.
- **Charts are easier to read.** Curved lines no longer overshoot the real figures between months, the line into the current month is dashed with "(so far)" in its tooltip so a half-finished month doesn't look like a drop, and chart axes read £4K rather than £4,000.00.
- **Expenses and Income on the Budget and Categories pages are tabs.** They had a ✕ and a + on them, which looked like remove and add buttons. The budget table also grows with the page instead of scrolling inside it, and Total Spent no longer has a red ✕ for its icon.
- **Summary cards look the same on every page**, in the style of the dashboard's, and figures show "--" rather than "$0" until they have loaded.
- **The help button has moved to the bottom of the sidebar**, beside **Tools & Settings**. It used to float over the bottom right of the page, where it covered the delete button of the last transaction on screen.
- **Empty pages share one look**, and Accounts, Assets, Pensions, Savings Goals, Tags, Projects and Exchange Rates show a loading indicator instead of a blank page while their data loads.
- **Month names follow your Nextcloud language** instead of the browser's, now in charts and reports as well.
- **Only the owner of a shared account can delete it.** Anyone with write access could delete a shared account along with all of its transactions. People it is shared with no longer see the delete button.
- **The user picker for sharing follows your Nextcloud sharing settings**, including whether users can be listed at all, limiting to your own groups and "only share with group members".
- **Reports agree with each other.** Categories excluded from reports, or muted, were only left out when grouping by category, so the same month gave a different total grouped by month, vendor, account or tag, and in the Cash Flow, Category by Month and tag reports. Every grouping now leaves them out the same way, including the parts of split transactions filed under them, and transfers between your own accounts are left out of the category view as they are everywhere else. Income & Expenses now lists income by category, where it used to list your 15 biggest payers and leave the rest out of the total, and it has an Uncategorized row (as does spending or income grouped by category), so income you haven't filed yet still counts and Net matches Cash Flow. These reports also convert accounts in other currencies the way Cash Flow does, so they still agree when your accounts are in more than one currency.
- **Year over Year matches the other reports.** In the all-accounts view it counted both sides of every transfer as income and spending, along with pension payments, future scheduled transactions and excluded categories. It now uses the same figures as the Cash Flow report to the penny, converting accounts in other currencies the same way and keeping all of a crypto account's decimal places, and category spending has refunds taken off as the Budget page does.
- **Budget alerts, the budget status tile and applying rules to a lot of transactions are much quicker.** **Apply Rules** saves the changes 500 transactions at a time, and if the database refuses one, only that one is left unchanged. Its preview and its list of what changed show the first 500. The daily digest and bank sync are also spread over the cron runs one user and one bank connection at a time, so one slow bank no longer holds up everyone else.
- **Large ledgers are quicker to work with.** Importing a big statement reads the rules and the account's existing transactions once, where it read them again for every row. Exporting transactions to CSV is several times faster (63,000 transactions now take 2 to 3 seconds, where they took up to 22), deleting thousands of selected transactions at once is several times faster as well, and the transactions list gets the tags with the page rather than asking for each row's tags separately. Reports, Year over Year and the dashboard are quicker on long histories with accounts in more than one currency, as your base currency and exchange rates are read once rather than for every transaction, and Repair Data's **Scan for Issues** is quicker on long histories too. The page of an investment or crypto account no longer downloads and stores the same exchange-rate history again for each transaction, which could take 10 seconds or more.
- **Error and success colours, badges and chart labels are readable in the dark theme.**
- **A page that fails to load says so and offers Retry**, where it used to show an empty list with buttons that did nothing. An account whose transactions failed to load no longer says it has none.
- **Factory reset removes everything.** It left tag sets, interest rates, recurring pension contributions, debt scenarios, import templates, saved reports, the shares you granted, bank connections and transaction tags behind. Shares other people granted to you are kept.
- **Bank sync with SimpleFIN only connects to simplefin.org.**
- **Budget opens faster.** Reports, Forecast, Pensions, Assets, Import, Rules, Bills, Bank Sync, Exchange Rates and Projects are now loaded the first time you open them rather than all at once, which cuts the download when the app starts by about a quarter.
- **An account's transaction list shows the same details as the Transactions page**, including the pending, not in forecast and pension badges and the reference, and a transfer's label is translated in both.
- **Import History lists your imports.** The tab was always empty. It now shows each import's date, account, number of transactions and the dates they cover. The Download and Rollback buttons have gone, as there was nothing to download and rolling back never removed anything.
- **The Skip Duplicate Transactions switch has gone from Settings.** It never did anything: duplicates are skipped on import unless you tick **Import flagged duplicates too** on the import screen.
- **Reconciliation History shows the latest two.** An account's page listed every reconciliation, up to 20, above its transactions. It now shows the two most recent, with **Show all** under them for the rest and **Show fewer** to fold them away again. Two or fewer show as before. Suggested by @SGiersch ([#418](https://github.com/otherworld-dev/Budget/issues/418))

### Fixed
- **The API and Convert to transfer no longer post into a closed account.** The API accepted a transaction for a closed account, and **Convert to transfer** could make one the other side of a transfer, which left the account holding money it was closed without. Both are now refused until the account is reopened, and the API answers `account_closed`.
- **Messages are readable on Nextcloud 32 and later.** The Quick Add page's messages and the pop-up notifications in the corner of the page used Nextcloud's new pale error and success colours for their text, so on a white page they were close to invisible.
- **A camt file with a statement for each day counts every day.** When a file held several statements for the same account, the import screen's summary for that account counted only the last one's transactions.
- **Deleting an account forgets which OFX and QIF accounts were imported into it.** The remembered routing was left behind pointing at an account that no longer existed, and went into backups that way.
- **The receipt pickers only offer files that can be attached.** They offered any image, so a GIF or BMP was only refused once the transaction had been saved. An iPhone photo is still handed over as a JPEG, which receipt scanning can read.
- **A transaction marked unreconciled can be reconciled again.** Marking a reconciled transaction unreconciled left it tied to the statement it had been reconciled against, so it could not be ticked when you reconciled a later statement, and nothing said why. It now leaves that statement, and the change is written to the audit log.
- **An investment account's figures no longer draw over its name.** The top of an investment account's page has five figures, and when they didn't fit beside the account name they were drawn over it, its type and its status dot, which was worse with longer translations such as German. The figures now move onto a row of their own when there isn't room, and wrap onto more lines if they still don't fit. Reported by @SGiersch ([#423](https://github.com/otherworld-dev/Budget/issues/423))
- **An income category's details show its income as positive.** Category Details showed the total and average of an income category as negative, so a €1,000.00 salary read as -€1,000.00 under **Total Spent**, while the chart and This Month beside it showed €1,000.00. They are now positive, the total is labelled **Total Income** and the chart **Monthly Income**. Reported by @SGiersch ([#422](https://github.com/otherworld-dev/Budget/issues/422))
- **Quick Add's drop-down lists no longer cut off the bottom of their text.** The account, type and category fields were a few pixels too short for the text in them, so the bottoms of the letters were lost. Every field on the page is now the same height, and tall enough for its text.
- **Quick Add shows apostrophes in its messages.** In a language that uses them, the Save button and the error messages showed a code in place of each apostrophe, so in French the button read `Enregistrer l&#039;opération` after every save.
- **The dashboard's budget tiles work again.** The Budget Progress tile drew its bars with no height, so they never showed, and went back to the current month, all accounts and shared accounts included after every reload, whatever its settings said. The Budget Breakdown tile left its Category column empty, and the Budget Health tile always showed "--" instead of how many budgets are on track.
- **Editing a transfer shared with you no longer clears its category.** A transfer whose category wasn't shared with you opened with "No category", and saving it, even unchanged, removed the category from the owner's transfer. One into or out of an account that wasn't shared with you couldn't be saved at all. Both are now kept as they are, as bills and recurring income already did, and a transfer paying a card you can't see keeps its statement or minimum-payment amount.
- **Receipt scanning through the Otherworld relay uses its new address.** The relay moved to api.otherworld.dev and the old ocr.otherworld.dev address no longer answers, so scans and the subscription links failed to connect.
- **A category added after a month's budget adjustment can be budgeted in that month.** An adjustment keeps a copy of every category's budget from when it was made, so a category created afterwards had none, and changing its budget for that month failed with "No budget snapshot found". Saving it now adds the category to the adjustment, starting from the budget the page was showing, and leaves the other categories alone. Contributed by @almeidandres ([#416](https://github.com/otherworld-dev/Budget/pull/416))
- **Bills, transfers and income show the right paid state and dates.** A bill's paid state was judged by calendar month or by its last payment date, and each page worked out dates its own way, so the Bills page, the Transfers page, the Bills Calendar and the dashboard could disagree. A custom bill could jump a year ahead, a one-time bill with no month landed on 1 January next year with an empty Due Date, income read Received beside a date still to come, and editing a bill after paying it put it back on the payment it had just made. Bills, transfers and income now follow one schedule: the next date is the first payment not yet made, received or skipped, paying settles exactly that payment, and an edit that leaves the schedule alone leaves the date alone. A bill with no due day or month set keeps the day and month of its start date when it is paid, skipped or auto-paid, and a bill or income set up before this version whose next date was saved on the 1st or in January counts that date as the payment for its month, quarter or year, rather than being paid again on its start date's day. A twice-monthly bill or income on the 13th to 15th that was due on the 28th isn't paid again a couple of days later. Reported by @TerjeTM ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **A bill is paid once.** An imported statement now replaces a payment you had already marked, or auto-pay had booked, instead of adding a second one. That works for every one of the bill's payments the statement holds, in whatever order it lists them, and a split with a contact, receipts, tags and notes on the payment move to the bank's transaction. A payment you have reconciled is left as it is, and the bank's transaction for it isn't used to pay the next one instead. A double click creates one bill, transfer or income, and paying from a page left open on an old date is refused with "Reload the page" rather than paying the next one. Linking a bank transaction to a bill pays it properly or not at all, and a deleted bill's old payments can be matched to a new bill. An imported withdrawal for a recurring transfer already marked paid replaces that payment rather than also paying the next one, and payments added with **Record transaction** before this update don't come back in the unrecorded payments card.
- **A bill's pre-booked transaction stays pending until the bill is paid.** The background job booked it on its due date while the bill was still unpaid, so the money left the balance once then and again when the bill was paid. The update puts those rows back to pending, and so does restoring a backup made by an earlier version, leaving alone a payment recorded with **Record transaction** after paying a cycle late. Rows in an account that has since been deleted are left as they are, so they can't stop a bill being deleted, a factory reset or a deleted user's data being removed.
- **Mark Unpaid undoes the whole payment.** It also removes a transaction added with **Record transaction**, puts back the pre-booked transaction a linked bank transaction replaced, removes both sides of a transfer the app booked, while a transaction that came from your bank is kept and only unlinked, and warns before deleting a payment reconciled against a statement. Mark Unpaid and Mark Unreceived also survive a backup restore. The **Undo** in each notification on the Bills, Transfers and Income pages undoes the action it was shown for, where an older one could revert a later payment instead.
- **Recurring transfers book both sides.** Paying one always credits the destination account and converts between currencies when the two accounts differ, including when it is paid from the bank's own withdrawal. A transfer between currencies that 2.54 had already booked ahead is converted when it is paid as well, where it would have credited the same number in the other currency. It can be paid by the bank's own pair of transactions, and when the destination account's statement is imported or synced, the bank's credit takes the place of the deposit the app booked, whichever statement comes in first, however the transfer was paid and even when the bank credits it a few days later, so the money doesn't arrive twice. Within one currency it has to be the same amount, between two currencies within 10% of the converted amount (banks use their own rate and fees), and a credit that matches one of your recurring incomes, such as a salary of the same amount, is never taken for it. With no exchange rate the transfer can't be paid from a bank transaction. A deposit you have reconciled is kept. A salary and a rent bill are no longer paired up as a transfer. Paying a card in another currency by its statement, balance or minimum payment converts the amount taken from your account, where it took the card's figure as it was. A **Minimum payment** transfer to a card with no minimum payment set is now refused, where it paid 0.00 every month and showed as paid.
- **Recurring income.** One receipt settles one payment and is dated the day it arrived, an imported payment marks the income received and takes the place of a credit already booked for it, keeping its category, receipts, tags and notes, and undo removes only the income's own credit. Detect Income stops offering income you already track, puts what it finds on the right day and always gives it a name.
- **Dates follow your timezone.** Overdue, due today, this month's counts, balances as of today, reports and the Nextcloud dashboard widget used the server's date, which is UTC. So for the first hours of each day east of Greenwich, and every evening west of it, they were a day out: a purchase made after midnight in Sydney was missing from the balance until midday, and a bill due today in Los Angeles showed as overdue in the evening. They now use your Nextcloud timezone, and scheduled transactions clear within the hour of the account owner's midnight. A reconciliation adjustment made in the evening west of Greenwich is no longer dated tomorrow, which kept the reconciliation from finishing. The budget tile, budget alerts, unusual spending alerts, the API's budget status, an account's This Month figures, Year over Year, the digest and the scheduled monthly report follow your date as well, so they no longer show last month on the morning of the 1st east of Greenwich.
- **Auto-pay and reminders.** Auto-pay is due by each bill's own date, where a weekly bill only auto-paid once a month. A weekly or fortnightly bill that fell behind because of that pays every missed payment in one go after the update, each dated on its own due date, and uses the bank's transaction for any of them already imported from a statement rather than booking a second payment beside it. A bill whose auto-pay couldn't record the payment is put back and reported, instead of moving on with nothing booked, and two auto-pay runs at the same time pay a bill once without switching its auto-pay off. Reminders go out once per due date, with one overdue notice if the bill is still unpaid after it, so a weekly bill paid a day late still gets the next week's reminder.
- **Card holds from bank sync.** A bill paid by a hold stays paid once, by the payment that posts. A cancelled hold no longer leaves its bill paid, a posted payment takes the bank's final amount and description, it no longer takes over another merchant's hold, and holds still post or clear after **Include pending** is turned off.
- **Amounts are in the right currency.** Bills, transfers, income and their notifications show amounts in their account's currency, and the Monthly Total cards convert them to your base currency, where euros were added to pounds. Detected bills and split remainders show in the account's currency too.
- **Detect Bills** stops offering bills and transfers you already have, puts what it finds on the right day and always gives it a name.
- **The Bills Calendar follows the same schedule as the Bills page**, the dashboard's bills and income tiles follow their settings, and the daily digest counts every bill due and lists overdue bills separately. The calendar says why an account shared with you has no projected balance.
- **Bills on shared accounts.** A bill on an account someone shared with you books its payments as the account's owner, and a split bill there uses categories the owner can see. A shared account's page shows its tiles and balance chart, and a shared card's Payment due tile counts the other person's payment.
- **One-time bills whose date was made up are flagged.** A one-time bill saved without a month, before the Due Date field existed, was given a date by the server: 1 January next year, or the invoice's day in the following year. As that can't be told apart from a real date, these bills now show **Check date**, and the edit form says the date was filled in, until you pick one and save.
- **Categories and tags.** Deleting a category takes it off bills and recurring income, and asks first when a scheduled payment uses it. A delete that is refused leaves the category's subcategories as they were, where it could already have deleted them along with their budgets and tags. Transactions left filed under a category deleted earlier counted in balances but in no category, not even Uncategorized; the update makes them Uncategorized. A deleted tag no longer follows a bill's payments.
- **Pensions.** A contribution counts in the pension's balance straight away. A scheduled contribution keeps its day of the month, posts one missed date at a time, shows as overdue when it is due, and when it can't post it stops and tells you, with the amount in the pension's currency. Deleting an entry keeps a bank transaction that came from your statement, and warns when its bank transaction was reconciled. A payment from an imported account is counted once, deleting a pension leaves its bank transactions out of spending, and balance history and the projected balance count scheduled contributions. An account name with an & in it shows properly on a scheduled contribution, and an imported payment is only taken as a pension contribution when it names the pension or its provider as a word of its own, or has no category and is within a few days.
- **Repair data no longer deletes real bill payments** or drops payments still owed. Payments an earlier Repair switched to scheduled are put back by the update.
- **Backups.** A restore keeps what you share and bills on shared accounts, and a restored bill keeps its split categories, reminders and due date. A dismissed unrecorded payment stays dismissed. Bank connections, import rule groups, rules that add tags or match on an account, and the account and tag filters of saved reports come back pointing at your restored data, where bank sync stopped and those rules and filters were lost, and so do the dashboard's tile filters, hidden categories and account order and your muted budget alerts. When a bank account's link to Bank Sync can't be matched to an account in the backup, the restore tells you, so you can choose the account again in Bank Sync. Undoing a pension schedule's last post after a restore no longer posts it twice. A damaged or hand-edited backup is refused with a message naming the file and nothing is changed, where it failed part way with a server error. Backups made by this version are marked as a newer format, so an older version of Budget warns before restoring one.
- **Reports, budgets and forecasts.** The forecast no longer counts transfers between your accounts as income and spending. Auto budgets count the bills that will show as spent, in the month shown. Budget alerts, the budget tile and the digest measure spending only, over every account you can see, and income targets are kept out of budget totals. A budget on a subcategory of a category set to **Exclude from reports** is left out of budget alerts, the dashboard's budget tiles, the Nextcloud dashboard widget and the digest, as it is on the Budget page, and the dashboard's Budget remaining counts a weekly or yearly budget's share of the month, where it counted the whole budget against the one month. A tag-linked savings goal counts the tagged transfers that feed it and takes off the ones out of savings, and the account page's This Month tiles count only what happened.
- **Transactions.** A bill's payment can't be set back to scheduled, deleting a scheduled transaction no longer says it changes the balance, and a scheduled payment can't be ticked into a reconciliation. Deleting an account switches off the bills that use it.
- **Splitting a transaction again can't lose its split.** A new split with a 0.00 part, or a part that wasn't a number, was refused only after the old parts had been deleted, so the transaction was left with some of its parts or none. Every part is now checked first, and a refused split changes nothing.
- **Create default categories no longer adds import rules that do nothing.** It added six rules with no category, which matched descriptions containing words like "shell" or "amazon" and then stopped your own rules from running, so the transaction stayed uncategorised, and the getting started checklist now offers it to every new user. Each default rule now files into its default category (a rule whose category isn't there isn't created), the ones still as setup left them are switched off by the update and when they come back from an older backup, and default rules now have priority 0 while a new rule starts at 1, so a rule you make runs before them. Their patterns match whole words, so a bookshop such as Waterstones isn't filed as a water bill, or "Mobile" as a petrol station.
- **Import rules made before 2.28 categorise imports again.** Since 2.28 a rule that hadn't been opened in the rule editor since, or that came back from an older backup, matched nothing when a statement was imported or a bank synced, and only worked from **Apply Rules** on the Rules page. They categorise imported and synced transactions again, and a rule with nothing it can do there, such as one with no actions or only a deleted category, no longer stops the rules after it.
- **Restoring a backup keeps cards and loans on the right side of zero.** A card or loan whose balance had crossed zero since it was opened, such as a card paid off past its balance or a loan opened in credit that now owes, came back on the wrong side with a wrong opening balance, which also moved net worth. It now comes back as it was.
- **Large backups export.** A backup of a big ledger, from around 110,000 transactions, ran the server out of memory and failed. The export is now built a little at a time and downloads as it is written, and holds the same data as before.
- **Saved reports work again.** Since 2.33.0 the **Saved reports…** menu showed blank entries and choosing one loaded nothing. They show their names and load their settings again.
- **Budgets, the forecast and the digest convert other currencies.** Spending in an account in another currency was added to the Budget page's Spent, budget alerts, the budget report, the dashboard's spending and budget tiles and envelope carry-over as if it were in your base currency, and the forecast added up balances in different currencies the same way. They are now converted at your exchange rates as the Cash Flow report does, on the dashboard from the moment the page loads rather than only after a tile's settings change, and Ready to Assign and the API's budget status use the same figures. The forecast leaves out an account with no exchange rate, as the dashboard does. The digest's income and spending now match the Cash Flow report too, with transfers between your own accounts left out.
- **Forecast warnings only come from a forecast with enough behind it.** The forecast counted the month in progress as a whole month and drew a straight line through as few as two months, so a new user could be warned of a negative balance on a few days of data, with a salary not yet paid this month projected to stop altogether. The forecast now learns from the twelve complete months before this one, only follows a trend once it has three of them and never projects income below the recurring income you have set up, and the warning waits until the forecast is reliable. Projected spending follows its trend only when it is rising: when your spending has been falling, the forecast assumes you keep spending your average, and never less than your bills, where a falling trend could project no spending at all. A steady history that really is heading below zero still warns.
- **Envelope budgets carry over what the Budget page showed as left.** A refund, or a transfer filed under the category on both sides, was ignored, so a refunded purchase counted in full and a monthly transfer to savings overspent the envelope every month.
- **Closing an account.** A bill or income set up by someone who can no longer post into the account, because the share ended or is read-only, stopped it being closed for good, and the message listed other people's items by name. Those are now ignored and let go of the account when it closes, with a bill's auto-pay switched off, and the message only names your own items. An account with a transaction booked in it for a later date can't be closed either, which the check missed when the transaction was a scheduled one.
- **Splitting, tagging, bulk editing and reconciling in an account shared with you.** With Read & Write you can now split and unsplit its transactions, tag them, and bulk edit, delete or reconcile them, where they failed with "Transaction not found" and the split form opened empty. You can reconcile the account itself and see its reconciliation history, interest and valuation too, where starting a reconciliation showed a database error and the history didn't load, and anyone the account is shared with can read that history. With Read only you can see a transaction's split parts, and opening a transaction no longer shows errors for its receipts or tag sets.
- **Reconcile started from an account's page lists only that account.** It opened the transactions list before its filters were filled, so the account filter was dropped and every account's transactions showed, and ticking one from another account did nothing.
- **Editing something shared with you no longer removes the owner's tags.** The bill and savings goal forms only show the tags and accounts you can see, so saving a shared bill took the owner's own tags off it and a shared goal lost its tag and account. Tags and links you can't see now stay as they are, and the same goes for a transaction's tags in a shared account and the tags a shared import rule adds.
- **Reports work for an account shared with you.** The Summary report failed and Cash Flow came back empty when you picked one, and so did dashboard tiles set to one.
- **Shared expenses.** Splitting a transaction from a shared account 50/50 or with one person stored no currency, so it showed in US dollars and the person's details left it out, and the update corrects the ones already made. Settling several splits at once recorded the whole payment against the first person, and now records each person's. A split whose transaction has been deleted, or is in an account you can no longer see, is listed under its note or "Shared expense" with its own amount, where it counted in the balance without being listed. Another user's contact, split or settlement answers "not found" rather than a server error, and across the app a request for something that doesn't exist no longer writes an error to the Nextcloud log.
- **Statement imports.** Two identical transactions in one QIF file are both imported, where the second was taken as a duplicate of the first. A CSV row whose description runs over more than one line is no longer dropped, an amount written as "45.00 DR" imports as money out, and a Category column files rows under the category you already have with that name, even when it is a subcategory, where it created a second one at the top level. The column can also give the whole path, such as "Food > Groceries" in a Skrooge export, which files the row under Groceries in Food and adds any level that is missing, where the whole cell became one category with that name. A category you already have named with the whole path still gets its rows, and a refund goes in the expense category it names, where it made an income category of the same name ([#421](https://github.com/otherworld-dev/Budget/discussions/421)). An amount with more than three decimal places, as crypto and investment exports have, was read as thousands, so "117.50000000" came in as 11,750,000,000, and it now imports correctly. A file imported before with those wrong amounts may bring its rows in again with the right amount, so delete the wrong ones. The review step shows each row in its account's currency and decimals, where a crypto import read "£0.00" and an OFX card in dollars showed pounds.
- **Unticking Apply import rules for categorization on the import screen leaves rules out.** The box was ignored, so rules still ran on the preview and the import. It now works, and for each new file it starts from the **Auto-apply Import Rules** setting.
- **The transactions list's Total gives one figure per currency.** With accounts in more than one currency on screen it added them together as if they were one currency. It now shows a total for each.
- **Unticking Split across categories unsplits a transaction.** Editing a split transaction, unticking the box and picking a category said "Transaction updated" and changed nothing. It now unsplits it into the category chosen, and split transactions opened from an account's page show their parts too.
- **A double click on Save creates one item.** A double click, or Enter pressed twice, could save a new transaction, account, category, rule, tag, contact, settlement or other item twice.
- **The Budget page's figures update straight away and add up to the penny.** Remaining, progress, the parent's total and the summary cards kept the old figure after you typed a budget, until the page was reloaded. Remaining also came out a penny short when budgets of different periods were mixed, and a budget spent exactly showed -0.00.
- **The Accounts page fits a phone again.** It showed three cut-off columns with Net Worth off the edge of the screen, and now shows the summary row and one column of accounts. The Budget page's column header, the Categories toolbar, the bill and income buttons and the Help page's system table fit as well.
- **Items shared with you read-only don't offer to change them.** They still showed Edit, Delete, Duplicate, Match transfer, Mark Paid, Mark Received and Skip, which the server then refused. Those are hidden now, along with Edit, Reconcile, Add Transaction and Import on an account shared with you read-only, and a shared transfer's Delete only shows with Full control, as a bill's does.
- **The API answers properly in a few more cases.** A transaction refused because its account was read-only or unknown held on to its idempotency key, so retrying the same draft on the right account failed with `request_in_flight` for a week, and it now records. Recording into an account you can't see says "Account not found" (404) rather than calling it read-only. A list sent where one value belongs is refused with a 400 when recording or editing, where a list sent as the vendor was saved as the text "Array" and one sent as the account recorded into the wrong account. `GET /api/v1/transactions` clamps `limit` again on Nextcloud 35, where 0, a negative number or anything over 500 got an empty error, and the info call answers at `/api/v1/` as well, which is where the API description sends generated clients, and they got a 404. Amounts are given in their currency's own decimal places, at least two, so 0.015 BTC no longer reads 0.02 and an app that sent a transaction back to change its description no longer changes its amount.
- **Upgrading from Budget 2.1.0 or older on Nextcloud 35 no longer stops with an error part way through.**
- **Share invitations go away once answered.** Accepting, declining or leaving a share left the invitation in your notifications.
- **A Budget result in Nextcloud's search opens the transactions it found.** Following one opened the whole Transactions list. It now opens filtered to the search, with the Filters panel showing it.
- **The account form keeps what you type.** A new account's starting balance went back to 0.00 when you changed its currency, its type or the in credit box, and Edit Account showed the previous account's values while it loaded, so an edit made in that moment was lost.
- **Debt Payoff shows the right figures.** Its Monthly Payment and each debt's minimum always read 0, and debts in other currencies were added up as if they were in your base currency, so a dollar card was counted as pounds. The totals are now converted as on the Accounts page, with each debt's own balance shown beside it. The plan also pays the same amount every month: when a debt is paid off, its minimum payment goes on to the next one, as a snowball or avalanche should, where the freed payment was dropped and the debt-free date came out years late.
- **Decimal Places set to 0 shows amounts without decimals.** The preview in Settings showed it, however the rest of the app kept two places. Amount fields still take decimals when you type them.
- **A budget cycle with a start day no longer loses a day next to the clocks going forward.** In London with the start day on the 30th, spending on 29 March fell into no cycle at all.
- **Account tiles draw their balance trend line, and the Institution field suggests banks again.** The trend line never drew, and the Institution field on the account form never showed its suggestions, and picking one did nothing. An account's balance trend and the dashboard's one-account chart now end at today's balance, where they ran a day behind.
- **Quick Add shows subcategories under their parent.** Its category list was flat, so two subcategories with the same name, such as Other under Food and Other under Travel, looked identical. Subcategories are now listed indented under their parent category, the way the main app's category pickers show them. Reported by @fatino ([#409](https://github.com/otherworld-dev/Budget/issues/409))
- **No more false JavaScript-Format errors in Weblate.** Five strings with a percentage in them, like "{percent}% of what is already in {account}", were marked as printf-style strings, because "% o" looks like a format code. Weblate then flagged good translations such as German "{percent}% der" as broken. They are now marked as plain strings, so the error goes away and translations need no change. Reported by @SGiersch ([#415](https://github.com/otherworld-dev/Budget/issues/415))
- **The Bills page cards count bills shared with you.** Due this month, Overdue, Monthly total and Paid this month only counted your own bills, although the list under them included shared ones, so a shared bill that was overdue was listed while the Overdue card said 0.
- **On a phone a form's title no longer hides under the Nextcloud header.** In Firefox on Android the edit transaction form, and other forms like it, could open with their title behind the header bar. Forms now open in the space below the header.
- **A link to one transaction opens it.** A link ending in `#transactions?id=` followed by a transaction number, which the Android companion app opens when you tap a transaction, now opens that transaction's edit form, where before it only showed the list. Opening or duplicating a transaction that wasn't in the loaded list failed with an error in the same way, and now works.
- **A shared account shows the same balance for both of you.** On the Accounts page your own accounts leave out future-dated transactions, however an account someone shared with you showed its stored balance, which counts them, and wasn't converted to your base currency. So a joint account with next week's rent already entered showed less for the person it was shared with than for its owner. Shared accounts are now worked out the same way as your own, on the dashboard, in net worth and in the forecast as well.
- **A very small crypto balance no longer breaks pages.** An account holding less than 0.0001 of a coin, or a rounding leftover in its future-dated transactions, made the whole Accounts page fail to load, along with the account's own page, the dashboard totals, the Nextcloud dashboard widget and the API's account list.
- **Adding a subcategory under a shared category gives a clear answer.** Categories shared with you were offered as a parent when adding a category, however only the owner can add subcategories to one, so saving failed with a raw database message. Shared categories are no longer offered as a parent, and moving or dragging your own category under a shared one is refused with "Only the owner can add subcategories to a shared category". Where you and the person sharing with you both have a category with the same name, the parent list also now offers your own category, where before it could pick theirs. Editing a shared rule to use a category the rule's owner can't see now says that, in place of "invalid category ID". Reported by @belze-bu ([#402](https://github.com/otherworld-dev/Budget/issues/402))
- **The rules list shows a Set description badge.** A rule whose action sets the description showed no badge for it in the list, so it looked like the rule did nothing. Contributed by @saviq-work ([#405](https://github.com/otherworld-dev/Budget/pull/405))
- **Import rules accept every regex the server can run.** The rule builder checked regex patterns in the browser, whose regex engine is not the one rules run with, so valid patterns such as `(?i)` inline flags were refused. Patterns are now only checked when the rule is saved, and a bad one is refused with the reason rather than a general "Failed to save rule". A pattern can also be written as `/pattern/flags` to set its own flags, for example `/^ORDER-\d+$/` to match case-sensitively, where a plain pattern still ignores case. Contributed by @Saviq ([#403](https://github.com/otherworld-dev/Budget/pull/403))
- **A bill due on the 1st keeps its date after being paid early.** Paying a bill ahead moves its next due date on, but for a monthly, quarterly or yearly bill due on the 1st of the month, any later edit to the bill, even just renaming it, put the due date back to the next 1st as if it had never been paid.
- **The Category by Month report adds up.** Transactions with no category were left out of it altogether, so a month's Net total didn't match the same month on the other reports. They now have an **Uncategorized** row at the bottom, which also counts the parts of a split transaction with no category, and the rows add up to the Net total. Categories shared with you have their own rows as well. It's in the CSV and PDF exports too.
- **Dialogs close when you leave the page.** Going to another page with the browser's Back button left an open dialog on top of the new page. The dialogs the app builds as it goes, the duplicates finder and the transfer form among them, also ignored Escape and let the keyboard wander behind them, and most dialogs were hidden from screen readers while open.
- **Buttons on the Sharing and Bank Sync pages are styled.** Accept, Invite, Revoke, Leave and Disconnect used button classes the app never defined, so they showed as plain browser buttons.
- **Switching Categories between Expenses and Income no longer clears the selected tab on the Bills, Budget and Transfers pages.**
- **The "Budget adjusted from" message named the previous month** for anyone west of Greenwich, and a savings goal's target date could show the day before, as both read the date as UTC. The target date now follows your date format setting as well.
- **The Overdue card on the Bills page showed an empty circle**, along with a few other icons the app asked Nextcloud for under names it doesn't have.
- **Cards and column headers can be used from the keyboard.** Account, asset, pension and contact cards, the category tree, rule groups and sortable columns can be reached with Tab and opened with Enter, and icon buttons and fields that had no name for screen readers now have one.
- **The Rules page no longer scrolls sideways.** The sort arrow for the rule list picked up the transactions table's styling, which placed it absolutely, so it was drawn at the far right edge of the page instead of beside its column heading and made the page 2px wider than the window.
- **Icon buttons have names for screen readers.** Around 80 icon-only buttons (edit, delete, close and the like) were named only by their tooltip, which touch screens never show and some screen readers skip. The dashboard's tile size buttons now read Extra small, Small, Medium and Large in your language, where they were in English only.
- **Changing a credit card's statement day now saves.** It was only stored when the account was created.
- **Crypto balances keep all 8 decimal places** when a scheduled transaction clears or a backup is restored, where they were rounded to 2, and so do an account's running and projected balances and the parts of a split transaction when its amount changes. A yen split's parts are rounded to whole yen.
- **Tags created inside a category are included in backups.** They were never recorded against their owner, so since 1.0.44 they were left out of backups and restores and survived a factory reset. The update fixes existing tags, but a backup made before updating still lacks them, so make a new backup once you have updated.
- **Restoring a backup works on PostgreSQL.** It failed with "invalid input syntax for type boolean" whenever the backup held tags or other yes/no settings. A restore also keeps each account's wallet address, interest settings and last reconciled date, which were being reset, and restoring over existing data no longer leaves orphaned receipt links behind.
- **Transaction search works on Nextcloud 30.** It used a function added in Nextcloud 31 and failed with an error.
- **Rules with an "is between" condition made in the rule builder now match.** They never matched anything as the range was saved as text. Existing rules start working without being saved again, a range can start at 0, and a quote mark in a condition no longer breaks the rule editor.
- **A report filtered by tags no longer counts a transaction twice** when it has two of the chosen tags.
- **Report totals no longer show leftovers such as 0.30000000000000004.**
- **Budget carryover no longer counts a split transaction that pays into a pension as spending.**
- **Names containing "&" or quotes no longer show as "B&amp;Q"** in some labels, tooltips and warnings.
- **Buttons that only appeared on mouse hover** can be reached by keyboard and on touch screens.
- **Screen readers announce** the form fields that had no label, the transfer link in transaction lists, and budget progress including when a budget is overspent.
- **Dates using a month name no longer garble months containing "j" or "d"**, such as French "janv.".
- **An error during bill auto-pay no longer stops the reminder job** for everyone else.
- **Forecast month labels and pension chart dates** follow your language and date format instead of showing in English.
- **Some bulk actions and settings switches said they had worked when the server had refused them.** They now show the error.
- **The rules list showed "No actions" for every rule made in the rule builder.** It now shows each rule's category, vendor, tags and other actions.
- **Routing number and sort code checks on the account form never ran.** They were sent under the wrong field name, so only IBAN was checked.
- **A receipt that failed to attach to a new transaction** now shows the warning saying so, where the failure used to go unnoticed.
- **Dropping a category next to one of its own subcategories no longer loses it.** It made the category its own parent, so the whole branch vanished from the list and editing or deleting it could hang. That move is now refused, and categories already caught this way come back at the top level after the update.
- **Resetting your data, restoring a backup or deleting a user no longer leaves other people's data pointing at it.** Their transactions, bills and income stayed filed under your deleted shared categories, their transactions kept your tags, their bills kept auto-paying from your deleted shared accounts and their transfers stayed paired with deleted rows. Those links are now cleared the same way deleting a single category or account clears them, and a recurring pension payment funded from an account that has gone stops auto-posting, where it went on recording payments with nothing leaving any account.
- **Dashboard tiles showing some of your accounts, or filtered by tag, add up properly.** Spending in categories excluded from reports was taken off their totals from every account, including the ones the tile leaves out, so a total could go negative, and a shared category took the other person's spending off yours as well.
- **Removing duplicate categories, or all of them, in Setup takes them off split parts too.** The parts were left filed under a category that no longer existed.
- **Account pickers no longer offer accounts shared with you read-only.** The transaction form, Quick Add, bills, transfers, income, rules, import and reconcile listed them, and saving into one was refused. Imports and bank sync now offer only your own accounts, as importing into an account shared with you always failed. A savings goal can still track one.
- **The number format preview in Settings updates when you change it.** It kept showing the old format and each change logged an error.
- **Typing an amount for a transfer between currencies sends one exchange rate lookup.** It sent one for every time the form had been opened, and a slow earlier reply could overwrite the amount you had just typed.

### Security
- **Undoing a bill payment only removes that payment's own transactions.** It deleted any transaction the request named, including other people's unshared ones.
- **Mark Paid only links transactions in accounts you can change.** It would link any transaction whose id it was sent, including one in an account you couldn't see or one shared with you read-only, and pay the bill with it. Mark Paid now only offers, and only accepts, transactions in accounts you can write to.
- **Ending a share cleans up after itself.** Mark Paid, Skip, undo and auto-pay went on writing to and deleting from the owner's account, the bills' pending transactions stayed in it, and Mark Paid still listed the owner's transactions as possible matches. The other person's own transactions, bills, income and import rules also kept the owner's categories and accounts, so their lists showed names they could no longer see and saving them again was refused. Now, when a share is revoked or left, or accounts or categories are taken off it, those become uncategorised, and bills, income, savings goals and pension payments let go of the account, with auto-pay and auto-post switched off. Their splits with contacts are kept and still count, and sharing again works as normal. A transfer into an account that is no longer shared, has been closed or was removed by its owner's reset is refused with "Edit the bill and choose another account" until another one is chosen, rather than being marked paid with nothing recorded.
- **Deleting a Nextcloud user removes their budget data and shares.** Their bills kept auto-paying into accounts others had shared with them, the people they had shared with kept write access to their accounts, and a new user later given the same user name would have inherited all of it, including the shared expenses other people had linked to them. The removal works for very large budgets on PostgreSQL too, and is all or nothing, so if it fails nothing of theirs is removed and it can be run again, however the access other people gave them is still taken away straight away. Background jobs no longer act for a deleted user either, so data left by users deleted before this version no longer auto-pays into accounts shared with them, and `occ budget:purge-deleted-users` can remove it.
- **A split stops showing a transaction that is no longer shared.** Someone could split a transaction from an account shared with them with a contact linked to another user, who went on seeing that transaction, edits included, after the account stopped being shared. The transaction now shows only while the person who split it can see it. The split itself stays, with its own amount, under its note or "Shared expense", and still counts and can be settled.
- **Sharing a category no longer shows your other accounts.** Its details on the Categories page listed and counted the owner's transactions from all of their accounts, including ones never shared with the person viewing it. They now only cover the accounts that person can see.
- **A transfer no longer names an account that wasn't shared with you.** On an account someone shared with you, a transfer to one of their other accounts showed that account's name in the transactions list, "Transfer → Owner savings", although the account itself was never shared. It now reads "Transfer", as it already did over the API.
- **Names are always shown as text.** Payees and vendors from imports and bank sync, and the names of shared categories and accounts, were put into some lists as HTML, so markup in a name was rendered.
- **Tags in shared categories and accounts.** Someone with write access to one of your shared categories could edit or delete the tags in your other categories. A bill also accepted any tag, so its payments could show another user's tag, and the tag trends report named any tag it was asked about. Bills, and transactions in an account shared with you, now only take tags you can see that the account's owner can use, and the tag picker on such a transaction only offers those and says why when a change is refused.
- **Categories must belong to the ledger.** Transactions, splits, bills, recurring income, import rules and categorising in bulk accepted a category id belonging to another user, and that category's name then showed in the transaction list. Only categories the account owner can see are accepted now, including a bill's or recurring income's own category when it pays from or into someone else's account or is linked to a transaction there, and an import rule with such a category leaves it out when it runs. On an account shared with you, and on a shared bill or recurring income, the category also has to be one shared with you, and the category pickers there only offer those, while a category the row already has stays as it is, even one that isn't shared with you. Its name still shows wherever the transaction does, on the transactions list, the account's page and the dashboard, and the transaction, bill, transfer and recurring income forms show it greyed out as, for example, "Food (not shared with you)". An account that wasn't shared with you is still never named. Over the API, a new transaction with such a category is still recorded, without a category, and the response says why in `category_error`, so a capture is never lost.
- **Recurring income and bills only book into accounts you can post to.** Someone with write access to a shared income could point it at the owner's private account and book money there, anyone could pin income to another user's account, and someone with write access to a shared bill could move it onto their own account, after which the owner couldn't pay it. The account must now be one you can post to, and on shared income or a shared bill one its owner can use as well. Paying, skipping or undoing a shared bill, and marking shared income received with a payment or undoing it, also need write access to the account the payment goes into, and to a transfer's destination, where Read & Write on the bill or income alone let the other person book into, or delete from, an account hidden from them or shared read-only. Mark Paid, Skip, Mark Unpaid and Mark Received are only offered when you can change those accounts, and on your own bill or income the message says how to put it right.
- **A shared savings goal can't be pointed at an account or tag that wasn't shared.** Someone with Read & Write could link it to one of the owner's other accounts or tags and read its total. Both must now be ones you can both see.
- **A shared card payment can't reveal the card's balance.** Someone with write access to a shared transfer to a card could switch it to the card's statement or balance amount and read a card that was never shared with them. That now needs the card to be visible to the person making the change.
- **The calendar feed link stays with its account.** Any setting could be written through the settings API, including the calendar feed's secret token, and backups carried the token as well, so restoring someone else's backup, or setting the token by hand, could take over their feed link, and two people holding the same token broke the feed for both. Only the settings the app's own pages change can be written now, and backups no longer carry the feed link, so your own restore keeps your link and a new account gets a new one.
- **The budget report could read spending from another user's account** when given its id.
- **CSV exports can't run as spreadsheet formulas.** Text starting with =, +, - or @ is written so a spreadsheet treats it as text, and amounts stay numbers.
- **Uploaded statements and backups.** An uploaded bank statement can only be previewed or imported by the person who uploaded it, and a backup that unpacks to more than 200 MB per file or 500 MB in total is refused instead of running the server out of memory.
- **Moving a shared category needs Full control.** Someone with Read & Write could move one of your categories to another level of your list, and with Full control under categories that were never shared with them. Only Full control moves a category to another level now, and only under categories they can see.
- **Rules and edits only move transactions into accounts you can write to.** An import rule could move transactions into an account shared with you, even one shared read-only, which also left that account's balance wrong. A rule's Set Account now only moves transactions between the rule owner's own accounts, and the rule builder only lists those. Editing a transaction in a shared account could also move it into one of the owner's accounts that wasn't shared with you.
- **Linking a contact to a Nextcloud user follows the sharing settings,** and no longer shows the name of a user the people picker wouldn't show. Restoring a backup follows them too: a restored contact keeps its link only if you could have linked that person yourself, and the restore says how many links it removed.
- **Heavy requests are limited.** An account's balance history covers ten years at most per request, and exchange rates can be refreshed five times a minute.

## [2.54.0] - 2026-09-23

### Added
- **The Quick Add page can be installed as an app.** Adding it to a home screen (or installing it from Chrome or Edge on a desktop) used to open Budget's main page instead, because Nextcloud gives every page in the app the same web app manifest and that one starts at the dashboard. On iPhone this meant "Add to Home Screen" could not be pointed at the Quick Add page at all, and the only way round it was a Shortcuts workaround. The page now has its own manifest and icon, so the installed app opens straight to the form in its own window without the browser's address bar, which is what you want when paying at a till. Chromium browsers also need a secure (HTTPS) connection before they offer to install it
- **The import review says which rows have no description.** Description has to be mapped before a file can be imported, however nothing checked the cells under it, so a row with an empty description went through the review step without a word. Import rules that match on the description cannot categorise a row that has none, and in the file this came from five rows in six had been exported with the cell empty and showed as uncategorized with nothing to say why. A warning above the statistics now says how many of the rows have no description, with their row numbers, and that they will still be imported. A row whose description is filled in by a **Set Description** rule is not counted. Reported by @TerjeTM ([#388](https://github.com/otherworld-dev/Budget/issues/388))
- **A transfer can be skipped.** Bills have had a **Skip** button for a while, but the Transfers page never offered one, so the only way past a transfer that was not going to happen this time was to mark it paid and then delete the two transactions that created. The Transfers page now has the same **Skip** as bills: the due date moves on one cycle, any transactions pre-booked for the skipped date are removed and the next occurrence is pre-booked in their place, and **Undo** in the notification that appears puts the old date back. Suggested by @SGiersch ([#396](https://github.com/otherworld-dev/Budget/issues/396))
- **A payment without a transaction can be dismissed.** The *Payments without a recorded transaction* card lists any bill marked paid with no transaction behind it, and its only way out was **Record transaction**, so someone who had deleted the payment on purpose because the bank never took it was reminded of it for the card's whole 60 days. Each entry now has **Dismiss**, which keeps the bill as paid and stops listing that payment, and where the bill still holds its last payment a **Mark Unpaid** button as well, the same revert the list offers, for when the money never left at all. A dismissal covers that one payment only, so the bill's next payment without a transaction is flagged again. Reported by @TerjeTM ([#394](https://github.com/otherworld-dev/Budget/issues/394))
- **The Bills Calendar projects an account's balance through the rest of the year.** With an account chosen in the calendar's Account filter, a **Projected balance** row under the monthly totals starts from the account's balance today and carries it from month to month, taking off the bills still to be paid out of it and adding the transfers and recurring income still due into it, so each month shows what the account should hold by the end of it. Months already gone are blank, as anything paid then is in today's balance, and a bill still owed from an earlier month is counted in the current one. A shortfall is shown in red, hovering a month breaks it down into bills, transfers in and income, and hovering the row gives the balance it starts from and the lowest point in the year. Transfers are counted even when the table is set to hide them, since the money moves either way. The row is only shown for the current year, and not for **All Accounts** as there is no single balance to start from. The CSV and PDF exports carry the same row. Suggested by @TerjeTM ([#393](https://github.com/otherworld-dev/Budget/issues/393))
- **A What's new window after an update.** Each release can now come with a short note on what has changed, shown once the first time you open the app after updating, so new features don't go unnoticed in the changelog. It only appears for a release that has a note, a new install starts without one, and **What's new** on the Help & Docs page opens the latest notes again. The notes are in English only for the time being, as they go out with the release before there is a chance to translate them.

### Changed
- **Translations.** French, German, Polish, Russian and Ukrainian have been updated from Weblate.

### Fixed
- **Bill and income notifications reach the notification bell.** Bill reminders, overdue bills, auto-pay results and recurring income created automatically all carried the bill's or income's ID as a number, however Nextcloud only accepts text in a notification, so it discarded every one of them before they were shown. The other notifications (budget alerts, digests, unusual spending, forecast warnings, reports and share invitations) were not affected. All of them now go through.
- **Paid bills show when they were paid.** Marking a recurring bill paid moves its due date on to the next occurrence straight away, and the bills list only ever showed that date, so the **Paid** tab listed this month's payments next to next month's dates, and a bill marked paid by mistake could not be told apart from the rest. A paid bill or transfer now shows the date the payment was recorded, followed by the date it is next due. Reported by @TerjeTM ([#399](https://github.com/otherworld-dev/Budget/issues/399))
- **A one-time transfer is entered with a date.** The transfer form only asked for a day of the month, so a one-time transfer had no month, and the app filled the gap with January: a transfer entered on 22 September as due on the 28th came out due on 28 January of next year, and the Bills Calendar for this year never saw it. One-time bills have had a proper due date since 2.49.0, and the transfer form now asks for the same, in place of the day of the month. The date can be in the past, and the day and month follow it. A one-time transfer saved before this opens on the date the app had worked out, so the wrong year is there to be corrected. Transfers show in the Bills Calendar with **Include Transfers** ticked. Reported by @TerjeTM ([#395](https://github.com/otherworld-dev/Budget/issues/395))
- **Undoing a skipped payment no longer books a placeholder the bill had opted out of.** A bill with **Create future transaction** off keeps the next occurrence out of its ledger, and skipping it respected that, however undoing the skip put the placeholder back regardless, so a transfer with the setting off gained a pair of scheduled transactions as soon as a skip was undone. Found while adding **Skip** to transfers ([#396](https://github.com/otherworld-dev/Budget/issues/396))
- **Turning on Create future transaction in the same save as a schedule change books the next occurrence.** Editing a bill's due day, frequency or start date and ticking **Create future transaction** at the same time saved the setting but did not pre-book anything, and a transfer switched to a statement, balance or minimum payment amount along with a schedule change kept its old placeholder at the old fixed amount. Both were down to the new due date being worked out on the bill before those checks compared the old settings with the new ones, so they saw nothing had changed. Found while adding statement amounts ([#347](https://github.com/otherworld-dev/Budget/issues/347))
- **The budget report's Spent column only counts the accounts in view.** The Budget page and the carried-over amounts have counted only your own accounts and the ones shared with you for a while, however the budget report and the dashboard's Budget Progress tile took Spent from every account with a transaction in the category. With the tile set to leave shared accounts out, spending in them was still counted. Spent now uses the same accounts as the rest of the report.
- **A budget on a parent category counts what is spent in its subcategories.** Budget alerts and the budget report only counted transactions filed directly under the budgeted category, so a budget on Housing with the spending filed under Rent read 0 spent and never raised an alert. A budget now counts its subcategories as well, down to any subcategory with a budget of its own, which is measured on its own and not counted twice. Subcategories left out of budgets or reports stay out. After updating, alerts may appear for parent budgets that were overspent all along.
- **A database column lost during an update comes back on its own.** Since June several instances have hit "Unknown column" on saving, with Nextcloud recording the update that adds the column as done ([#289](https://github.com/otherworld-dev/Budget/issues/289), [#302](https://github.com/otherworld-dev/Budget/issues/302), [#333](https://github.com/otherworld-dev/Budget/issues/333), [#398](https://github.com/otherworld-dev/Budget/issues/398)). The cause is now known and reproduced: Nextcloud applies each database change by comparing the whole database with a snapshot taken when the step started, and removes anything the snapshot did not have, so two app updates running at the same time take out each other's freshly added columns, and the Apps page's **Update all** runs every app's update at once. The app now checks its own tables after every update and re-runs the change behind anything missing, and the same repair runs when the app is disabled and enabled again, from the Apps page or with `occ`, and on `occ maintenance:repair`. The warning shown when a column is missing says so instead of naming `occ migrations:execute`, which nobody without a shell could act on. Reported by @malle214
- **The import review shows the category a Category column gives a row.** With a column mapped to **Category**, a row that no import rule has categorised is filed under the category that column names, and **Auto-categorized** counted it, however the table beside it read "Uncategorized" for the same row, so a six-row file could say "Auto-categorized: 3" above a table showing one category. The table now shows the category from the column, and **Show uncategorized** no longer hides those rows. A rule's category still comes first, as it does when the file is imported ([#388](https://github.com/otherworld-dev/Budget/issues/388))

## [2.53.0] - 2026-09-20

### Added
- **A transaction can be split between several people at once.** The Share expense dialog only split with one contact at a time, either 50/50 or a typed amount, so a bill shared between three meant opening it once for each person and working out their share by hand, and reopening it on a split transaction only offered to add someone else. It now lists all of your contacts with a tick box each, plus a row for you, and splits **Equally**, **By percentage** or **By amount**, showing what each person owes as you go. You are in the split by default, and unticking your own row divides the whole amount between the others, for something you paid on their behalf. A penny that will not divide evenly stays with you. Reopening the dialog shows the splits already saved, which can be changed, added to, or removed by unticking everyone, and a split that has been settled is shown but locked, with what it covered left out of what there is to split. Suggested by @justinlimbo ([#391](https://github.com/otherworld-dev/Budget/issues/391))
- **Project budgets.** A budget for a job that runs over months, such as a renovation, a wedding or a long trip, where a monthly budget that resets does not fit. A project covers a category and everything under it from a start date to an optional end date, with one total for the lot, and its subcategories can each be given an amount of their own, with what is left shown as unallocated. The new **Projects** page shows spent, remaining and how much of the time has gone for each project, and opens a breakdown per subcategory with a link to the transactions behind the figures. The spending is worked out the same way as on the Budget page, so refunds are taken off and split transactions count in the right subcategories. Creating a project can tick **Exclude from budgeting** on its category, so a big project bill does not show as over budget on the monthly Budget page. Projects can be shared with other Nextcloud users like savings goals, and anything the people you share the category with file under it counts towards the project. There is also a dashboard tile. Suggested by @justinlimbo ([#391](https://github.com/otherworld-dev/Budget/issues/391))

- **A new category starts on a colour nothing else is using, and several categories can be recoloured at once.** Every new category opened on the same blue, so a budget of twenty meant choosing twenty colours by hand and checking each new one against the rest. New categories now take the next colour from a palette of 32 that none of your categories use yet, and once all 32 are in use the one used least often comes next. For categories that already exist there is a **Recolor** button beside **Delete Selected** on the Categories page: tick the ones to change, or use **Select All**, and each is given a different colour, avoiding the colours of the categories left unticked. Suggested by @fatino ([#392](https://github.com/otherworld-dev/Budget/issues/392))

### Changed
- **Translations.** German and French have been updated from Weblate.

### Fixed
- **The red Delete Selected buttons can be read again.** Nextcloud paints a button marked as an error with dark red text on a red fill, so the label on **Delete Selected** in the accounts, transactions and categories lists was close to unreadable. Those three now use the app's own destructive red with white text, which also holds up on Nextcloud 30, where the error colour is a pale tint that white text disappears into
- **Deleting a contact removes what you split with them.** The confirmation said every shared expense with the contact would go, however only the contact itself was deleted. Its splits and settlements stayed behind, left out of every balance, and the transactions they belonged to kept a **Shared** badge that nothing could clear. Deleting a contact now removes its splits and settlements with it, and anything left behind by a contact deleted before this is cleared when you update ([#391](https://github.com/otherworld-dev/Budget/issues/391))
- **Restoring a backup keeps each category's report and budget settings.** A backup saved **Exclude from reports**, **Exclude from budgeting** and envelope budgeting for every category, however restoring it never read them back, so every category came back counted in reports and budgets with envelope budgeting turned off. They now come back as they were exported, along with the month the envelope started from. A backup made before these settings existed restores as before ([#391](https://github.com/otherworld-dev/Budget/issues/391))
- **Amber budget bars show their progress again.** A bar in the amber band showed empty: between 60% and 80% of a budget on the Budget page, and over 50% up to 80% on the dashboard's **Budget Progress** tile. A Nextcloud style for warnings outranked the amber fill and pushed it out of its bar. The fill now stays inside the bar ([#391](https://github.com/otherworld-dev/Budget/issues/391))
- **Bills can be shared from the Sharing page again.** The **Configure** panel only listed your bills, recurring income and savings goals if you had opened those pages since loading the app, and a section with nothing to list is left out, so going straight to Sharing showed no Bills section at all and there was no way to share them. Recurring transfers were never listed either. The panel now loads all three itself, transfers included. It also leaves out accounts someone else has shared with you, which could not be shared on and made the whole Accounts section fail to save if one was ticked. Reported by @fatino ([#392](https://github.com/otherworld-dev/Budget/issues/392))

### Security
- **A bill can only pay from, or into, an account you can post to.** Creating or editing a bill never checked the account it named, and a bill's payments are booked as that account's owner, so a bill could put payments into an account belonging to another user on the same Nextcloud, including one never shared with you or shared read-only. Bills now accept only your own accounts and ones shared with you at **Read & Write**, the same rule new transactions already follow. Editing a shared bill still leaves the account it already pays from as it is, even when that account was not shared with you

## [2.52.0] - 2026-09-18

### Added
- **Import templates remember the character encoding.** A statement in an encoding the importer cannot recognise on its own - an undeclared Cyrillic or Central European CSV reads as perfectly valid Western European text, just with the wrong letters - has to have its encoding picked by hand on the mapping screen, and that choice was lost on every import. A saved template now keeps it, and picking the template re-reads the file in that encoding straight away. Templates saved before this have no encoding stored and leave the picker as it is, so they cannot undo an encoding you have just chosen for the file in front of you. Contributed by @Saviq ([#384](https://github.com/otherworld-dev/Budget/pull/384))
- **Import rules can rewrite a transaction's description.** A new **Set Description** action replaces the description a transaction arrived with - `CARD PAYMENT TO TESCO STORES 2231` can become `Groceries` - either always or only when the description is empty. It runs on file imports, on bank sync and when rules are applied to existing transactions. Duplicate detection keeps using the description from the original file, so a statement imported again is still recognised after a rule has rewritten its descriptions. Contributed by @Saviq ([#385](https://github.com/otherworld-dev/Budget/pull/385))

- **The import review says which rows it cannot take, before you import.** A file with an Account column can carry rows whose account cell is empty, and with **Account for rows without one** left on **Skip rows without an account** those rows are dropped. The review step never said so: a 75-row file whose last 29 rows had no account read as "Total 75, New 0, Duplicates 46", and the only mention of the missing 29 was a dialog after the import had already run. The reasons were there all along, the review step simply did not show them. A warning now sits above the statistics, in the same place as the direction warnings, saying how many of the file's rows will not be imported and why, with the row numbers behind each reason. Where the reason is an empty account cell it points at the fallback account select below it, which is what fixes it, and choosing an account there clears the warning and brings those rows back into the count. The row numbers also match between the review step and the dialog after the import now, the review step counted from 0 whilst the import counted from 1. Reported by @TerjeTM ([#388](https://github.com/otherworld-dev/Budget/issues/388))
- **The Budget Alerts tile can be told which categories it may alert about.** Since 2.28.3 a category with no budget of its own falls back to the amount its bills and recurring income commit it to, so categories that were never budgeted against started appearing on the tile, and spending 190.00 against a 56.03 figure worked out from a bill reads as "239% over". The tile's settings, on the gear when the dashboard is unlocked, now offer **Only categories with a budget I set**, which leaves the derived budgets out and gives back what the tile showed before that fallback existed, and a list of every category with a budget in play that can be unticked one at a time. Rows whose budget came from a bill are marked, so it is clear which ones the checkbox covers. The filter is stored with your settings rather than with the tile, so budget alert notifications and the digest honour it as well, and the budget figures on the Budget page, the Nextcloud dashboard panel and the digest are untouched by it. With a filter on, a tile with nothing left to show stays up and says how many categories are muted rather than disappearing, which would take the gear with it. Reported by @TerjeTM ([#389](https://github.com/otherworld-dev/Budget/issues/389))

### Changed
- **The mapping screen redraws as soon as you change the delimiter, the header toggle or the encoding.** Changing the delimiter used to leave the columns and preview split the old way, with a note that the file would be re-parsed in the next step, and toggling **Skip first row (headers)** did not touch the preview at all - so neither could be checked before moving on. All three now re-read the uploaded file on the spot and redraw the column choices and the preview, keeping every column you had already picked that still exists. Picking a saved template does the same with the template's own delimiter and header setting, so its mapping lands on columns split the way it expects. Contributed by @Saviq ([#383](https://github.com/otherworld-dev/Budget/pull/383))
- **Translations.** Ukrainian is now included, the Polish and Russian translations asked for in [#382](https://github.com/otherworld-dev/Budget/issues/382) are in, and German and French have been updated from Weblate.

### Fixed
- **Expenses another user splits with you count towards your balance with them.** When another Nextcloud user split an expense with you it showed under **Shared with me** as outstanding, however your contact for that person still read "Settled", opening it listed no expenses, and the totals at the top of Shared Expenses left it out. Each split is stored against the person who made it, and a contact card only ever read the splits you had made yourself. A contact linked to a Nextcloud user now also counts what that user has split with you, from your side, so their "owes you £40" is your "you owe £40", and where you have both split expenses with each other the card shows what is left once one is taken off the other. Their splits are listed in the contact's details marked *split by* with their name, and the payments they record show in the settlement history as payments from you. Only the person who split an expense can settle it, so **Settle All** and **Record Payment** still only reach your own splits, and are greyed out when none of yours are open. The contact has to be linked to their Nextcloud account, the same as for **Shared with me**. Reported by @Bow-Wow75 ([#390](https://github.com/otherworld-dev/Budget/issues/390))
- **A paid one-time bill keeps its due date.** Marking a one-time bill paid cleared its next due date, and a bill created before 2.49.0 - when one-time bills gained a real **Due Date** - had nothing else to show, so a paid invoice read "No due date" in the list and opened with an empty Due Date beside the old Due Day and Due Month fields. The date a one-time bill was due is now kept when it is paid and the list shows it; bills paid before this release get their date back from the day and month they still hold, in the year nearest to the payment. The form no longer offers Due Day and Due Month for a one-time bill: the Due Date is its whole schedule, and it has to be filled in ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **The Bills Calendar no longer shows a bill as due for months it has moved past, or for months before it existed.** Since 2.49.0 a month was struck through only when a payment was recorded against it, so a bill marked paid with *Don't create any transaction* - a yearly premium in February - stayed green in September as if still outstanding. Every bill was also projected back to January whatever day it was created, so a bill added on 8 September read as owed for the eight months before it, and those months inflated the monthly totals. A month the bill has moved past without a recorded payment is now struck through with a dashed line and its tooltip says no payment was recorded, and nothing is drawn before the bill's creation date unless a start date says the schedule began earlier - a bill with nothing left in the year drops out of the table rather than sitting there as a row of blanks. A payment linked from before then still shows as a paid month ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **Tab-separated CSV files can be imported.** The **Tab** delimiter option sent the two characters `\t` instead of a tab, which the CSV reader refuses, so choosing it made the import fail - and a tab-separated file that *was* detected correctly showed a blank delimiter and was then read with commas. The option now sends a real tab, and a template saved from the old option is read as a tab too ([#383](https://github.com/otherworld-dev/Budget/pull/383))
- **The import review shows how many transactions the file holds.** **Total Transactions** on the review step always read 0, whatever the file contained. The account page has a transaction counter with the same element id, and it sits earlier in the page, so every update meant for the import summary went to that hidden counter instead
- **Clicking quickly through months on the Budget page no longer shows another month's figures.** Every month change starts its own loads of the spending and the budget amounts, and an earlier load that finished last replaced the newer figures, so June could show May's spending or May's budgets. Only the most recent load is shown now, and a budget load that fails leaves the base budgets rather than another month's. Contributed by @almeidandres ([#387](https://github.com/otherworld-dev/Budget/pull/387))
- **The dashboard follows your budget start day.** With a **Budget start day** set, the income, expenses, savings and budget-remaining figures at the top of the dashboard still covered the calendar month, and **Budget Progress** set to the current budget period used the budgets of the month the period started in - a period from 28 August to 27 September was measured against August's budgets. The top figures now cover the current budget period and show its dates under their labels, and both use the budgets of the month the Budget page lists that period under, the month its 15th falls in. Envelope carryover, which the dashboard only added for whole calendar months, now counts for the budget period too. The six-month charts stay on calendar months. Contributed by @almeidandres ([#386](https://github.com/otherworld-dev/Budget/pull/386))
- **Every budget surface agrees on which month is running when you have a budget start day.** A period is listed under the month its 15th falls in, so with a start day of the 10th, 5 September is still in August's period, and with the 28th, 29 September is already in October's. Budget alerts, and the **Budget Health** tile built on them, still used the budgets of the calendar month, the Budget page opened on the calendar month, and turning on envelope budgeting started the envelope in the calendar month too. All of them now use the period running today. The recurring-bill fallback and the "(projected)" carryover mark also treat that period as the current one, so a period that has already ended no longer borrows today's recurring figures. A category's details follow suit: **This month**, the trend and the monthly chart count spending per budget period instead of per calendar month, and the chart ends with the period running today. The same goes for the dashboard's **Monthly Comparison** tile, which now compares the running period with the one before, and for **This Month Income** and **This Month Expenses** on an account's page, and both show the dates they cover.
- **The Monthly Comparison and Weekly Spending tiles show the real figures.** Both tiles looked for income and expenses at the top of the summary they load, however the summary keeps them under its totals, so they showed zeros whatever was in the accounts. They read the totals now.
- **An overdrawn envelope shows as over budget.** When the overspend carried into a month is larger than that month's budget, nothing is left to spend, but the Budget page showed the row as "No budget set" with no remaining figure, and the dashboard's **Budget Progress** tile left it out. Both now show it as over budget, with what it owes as the remaining amount, as the alerts and reports already did.
- **The budget adjustment notice names the right month everywhere.** "Budgets adjusted from ..." and its confirmation dialog read the month as midnight UTC, so anywhere west of UTC they named the month before the one being adjusted
- **The Budget page shows the right period for a start day of the 15th everywhere.** The month picker's date was read as midnight UTC, which is still the 14th anywhere west of UTC, so in the Americas a budget start day of the 15th showed each month the period before the one it should

## [2.51.0] - 2026-09-11

### Added
- **Accounts can be deleted in bulk.** Tick the accounts you want gone and delete them in one go, from either the tile or the list view. This existed for transactions and categories but never for accounts, and the gap only really bites in the one situation that produces dozens of them at once - an import with the wrong column mapped to Account, which creates one account per distinct value in that column. Deleting those one at a time also ran into the delete endpoint's rate limit of ten calls a minute, and an account that still holds transactions costs two of them, so the clean-up stalled about five accounts in. The whole selection now goes in a single request. The destructive half is kept a separate decision: the first confirmation removes only the accounts that are already empty, and anything still holding transactions is kept back and asked about in a second dialog that names those accounts and totals their transactions, so nothing with history in it is deleted by a click meant for an empty account. Closed accounts can be selected too ([#381](https://github.com/otherworld-dev/Budget/issues/381))
- **The import preview warns when a column mapping is about to create a pile of accounts.** Mapping the wrong column to Account creates one account per distinct value in it, and mapping the date column gives you one account per day. The preview did list what it was about to create, but as a comma-separated line among the statistics, which reads as a note rather than as a reason to go back. Above five new accounts it is now a proper warning, sitting above the stats where the direction warnings already sit, because it answers the same question - whether to import at all. When most of the new account names parse as dates it says so outright and points at the account column mapping, rather than leaving you to work out afterwards why you have forty accounts ([#381](https://github.com/otherworld-dev/Budget/issues/381))
- **Bulk edit can add and remove tags.** Tagging a run of transactions meant opening each one in turn: the bulk editor only ever touched fields stored on the transaction row itself, and a tag is not one of them. **Tags...** in the bulk bar now adds and removes tags across the whole selection at once, a cross-page **select all matching** selection included. The two lists are deliberately separate rather than one set of checkboxes - a tag you leave unchecked is not touched either way, so adding one tag to a hundred transactions cannot quietly strip the tags those transactions already carry. Adding a tag a transaction already has does nothing, and neither does removing one it does not have, so the same change can be re-run over an overlapping selection without anything happening twice. Category tags are offered too, grouped under the category they belong to. A tag set belongs to one category, so across a selection spanning several it can only reach part of what you picked - rather than leave you to find that out afterwards, each group says how far it reaches (*applies to 12 of 50*), only the categories actually in your selection are offered at all, and the confirmation names any tag that fell short instead of claiming it did more. Anything the tags cannot cover is counted underneath, including split transactions, which have no category of their own once split. Removing is not restricted the same way: a transaction re-categorised after it was tagged keeps the old tag, and gating removal would leave that tag impossible to clear in bulk. Requested by @joeftiger ([#379](https://github.com/otherworld-dev/Budget/issues/379))

### Fixed
- **Names with an ampersand or a quote come out right in confirmations and messages.** A category called "Food & Dining" was named in its own delete confirmation as "Food &amp;amp; Dining", and the same went for anything carrying a quote or an angle bracket - an account, a contact, a saved report. Translated text has its inserted values escaped for HTML by default, which is right for the many places that text is used as markup and wrong for the two that show it literally: the confirmations and the little messages that slide in at the top right. Both now undo that escaping, so a name reads the way it was typed. This was true of the old browser confirmations too; it is simply visible now that the dialogs are the app's own ([#381](https://github.com/otherworld-dev/Budget/issues/381))
- **Editing a reconciled transaction in the list no longer asks twice.** Changing the amount, date or account of a reconciled transaction directly in the table warns you first, and that warning could appear a second time straight after you had answered it - once because opening it moved the cursor out of the cell you were editing, and once more when the table redrew behind it. Answering once is now enough ([#381](https://github.com/otherworld-dev/Budget/issues/381))
- **Confirmations stop working after a few of them in a row.** Every confirmation in the app was a browser dialog, and browsers offer to switch those off: after a handful in quick succession, Chrome and Firefox add a *Prevent this page from creating additional dialogs* checkbox to the box, and once it is ticked every later confirmation is answered no instantly without anything being drawn. From that moment the app looked broken rather than cautious - Delete did nothing whatsoever, no dialog, no error, no message, and nothing short of reloading the page brought it back. Clearing up a handful of accounts left behind by a mis-mapped import was more than enough to trigger it, which is how this came to light: two accounts deleted fine, and every delete button after that appeared dead. Confirmations, prompts and alerts are now drawn by the app itself, so there is nothing left for a browser to suppress. They take the keyboard - Enter confirms, Escape cancels, Tab stays inside the dialog - and a confirmation for something that deletes data now says so with a red button rather than a neutral OK. Reported by @missunderstoodninja ([#381](https://github.com/otherworld-dev/Budget/issues/381))
- **Tag pickers can be reached with the keyboard.** Every tag checkbox in the app was hidden outright rather than just visually, which takes it out of the tab order and out of what a screen reader can announce - the coloured badge was the only way to set a tag, and only with a mouse. The checkboxes are now hidden visually but still focusable, and a badge shows a focus ring when you tab onto it. Nothing looks different with a mouse ([#379](https://github.com/otherworld-dev/Budget/issues/379))

## [2.50.1] - 2026-09-10

### Fixed
- **Save stops working on the transaction form after the split editor has been used.** Turning **Split across categories** on and back off - or switching the type to Transfer with it on - hid the split rows but left them sitting inside the form. A hidden field is still checked by the browser, and an empty one it cannot put on screen is one it will not report either: the form simply refused to submit, with no message, no request and no error in the console, for every transaction from then on until the page was reloaded. Firefox and Chrome at least log something; Safari says nothing at all. Putting the split editor away now empties it, and a split amount is no longer a field the browser polices - an incomplete split was already caught on save, and says what is wrong in a way you can actually see. Reported by @SGiersch ([#380](https://github.com/otherworld-dev/Budget/issues/380))
- **Adding a transaction from an account preselects that account.** The **Add Transaction** button on an account's page was reading the account being viewed from the wrong object, so it always came through empty and the picker opened blank - on the one screen where there is no question which account you meant ([#380](https://github.com/otherworld-dev/Budget/issues/380))
- **Transfer matching finds the other half in a shared account.** A transfer between an account you own and one your partner has shared with you could not be matched: the search for the opposite leg only ever looked at rows you own, and a transaction in a shared account belongs to that account's owner, so the match dialog reported nothing to match and the bulk scan skipped the pair entirely. Linking the two was already allowed - it was only finding them that was not. The match dialog, the bulk scan and bulk linking now search every account you can write to, shared ones included. Accounts shared with you read-only are left out, because linking writes to both legs and a candidate you cannot write to could never have been linked anyway. Reported by @lexiconzero ([#378](https://github.com/otherworld-dev/Budget/issues/378))

## [2.50.0] - 2026-09-06

### Added
- **Budget alerts and forecast warnings actually notify you now.** The two switches at the top of **Settings → Notifications** have been there since the first release and never did anything - nothing read them, and the app had no such notification to send, so the only place a budget alert ever appeared was a dashboard card you had to go and look at. **Budget Alerts** now sends a notification the first time a category reaches your alert threshold (80% by default) in a budget period, and a second one if that category goes on to exceed its budget. That is the most it will send per category per period, so the nightly check cannot turn into nightly noise; a category that drops back under its threshold is forgotten, so it can alert again if it climbs back. **Forecast Warnings** sends at most one notification a month when the six-month forecast projects your combined balance below zero, naming the month it happens and the figure it falls to. Both default to on and are switched off from those same two checkboxes

### Fixed
- **The Bills Calendar never shows an occurrence as paid while the bill still says it is due.** 2.49.0 placed each payment on the nearest due date, and a bill paid twice at the end of a month - or paid a few days before the next cycle - had the extra payment land on the following occurrence, so the calendar struck through September while the Bills page showed the same occurrence as upcoming. The bill already knows which occurrences are done: marking one paid moves its next due date on a cycle, so everything before that date is closed and everything from it on is still owed. Payments are now only ever placed on closed occurrences; a second payment in a month shows as that month's larger amount rather than as a month that was never paid. Reported within the hour by @TerjeTM ([#375](https://github.com/otherworld-dev/Budget/issues/375))
- **One-time bills with the same name share one calendar row.** Now that paid one-time bills stay in the year's calendar, a garage that sent three invoices appeared three times, one cell each. They are folded into one row with a cell per invoice, each keeping its own amount, the way recurring bills already read ([#375](https://github.com/otherworld-dev/Budget/issues/375))
- **Exported reports come out in your language.** The PDF and CSV a report exports to were written with English labels whatever language Nextcloud was set to - the exporter never asked the translator, so a German user got *Total Income* and *Account Breakdown* in an otherwise German app. Every label in the report, Year over Year and Bills Calendar exports now goes through the same translations the screen uses, month names included, and the monthly scheduled report is produced in its recipient's language rather than the server's. Labels that already exist on screen are translated straight away; the few headings that only ever appeared in the exports are new to translators and fill in as the translations arrive ([#377](https://github.com/otherworld-dev/Budget/issues/377))
- **A monthly digest can report unusual spending.** Unusual-spending detection judges a month that is still in progress, so it stays quiet before the 10th - pro-rating the rent on the 2nd would flag it every time. The monthly digest is sent on the 1st, so its unusual-spending section was empty every single time it went out, and the weekly digest only filled it in on the weeks that happened to start after the 10th. The digest now asks about the period it is actually reporting on: a finished week or month, compared against the same six-month typical figure scaled to that period's length, with no early-month rule to apply because a finished period is not a partial one. That also settles a mismatch in what the digest was telling you - it reported *this* month's spending so far inside a summary of *last* week or month, and now reports the period it covers
- **The digest notification says how many categories are spending unusually.** The count was being attached to the notification and then never shown, so a digest that had found something looked exactly like one that had not

## [2.49.0] - 2026-09-04

### Added
- **A one-time bill can be dated in the past.** A bill only ever stored a day and a month, and every date it worked out from them was rolled forward past today - right for a schedule, useless for an invoice from last month, which became due next year the moment you saved it, and jumped again if you tried to edit it back. For one-time bills the schedule fields now give way to a single **Due Date**, taken literally: an August invoice entered in September is due in August, shows as overdue until you mark it paid, and lands in August on the Bills Calendar. The placeholder transaction a new bill pre-creates is always a scheduled one, whatever its date: with a past date it was being written as a cleared payment, booking the money as spent for a bill nobody had paid ([#375](https://github.com/otherworld-dev/Budget/issues/375))

### Fixed
- **The import's fallback account is reachable when the file has its own account column.** A blank account cell now falls back to the account you choose - but the select that chooses it was hidden the moment an Account column was mapped, so the fallback could never be set from the wizard and those rows still failed with "no account was chosen". On the preview step the select now stays, relabelled **Account for rows without one**, and is optional: leave it empty and such rows are skipped with that reason listed ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **On SQLite, a failed save now gets the unfinished-update hint too.** The hint recognised MySQL's and PostgreSQL's error codes and SQLite's "no such column", but SQLite words a failed INSERT as *table X has no column named Y* - which is exactly the failed save the hint exists for - and that slipped through, leaving the bare SQL. Found by running the check in a browser against a dropped column ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **The Bills Calendar shows what was actually paid.** Paid months were guessed in the browser from the bill's last payment date - every month up to it counted as paid - so a bill you started paying in September showed January to August paid too, and a one-time bill fell out of the calendar the moment paying it deactivated it. The cells now come from the payments recorded against each bill: a month with a payment is paid and shows the amount that actually went out, months still to come show the expected amount, and the monthly totals follow suit. A payment made a few days late counts for the month it was due, a payment with no scheduled month near it appears as an extra paid month rather than vanishing, and a bill that is inactive now but was paid this year stays in the year's picture ([#375](https://github.com/otherworld-dev/Budget/issues/375))

## [2.48.0] - 2026-09-03

### Added
- **Tags can be hidden once they have served their purpose.** A tag for a trip you have taken or a project that has finished keeps its history, but has no business in the picker for every new transaction — and deleting it would strip it from everything it is on. Editing a tag, on the **Tags** page for a global tag or in the category view for a tag-set tag, now offers a **Hidden** checkbox. A hidden tag is no longer offered when tagging a new transaction, bill, transfer or rule action, or when linking a savings goal, and it shows dimmed with a *Hidden* label where tags are managed so it can be found and unhidden. Everything that already carries the tag keeps it: the transactions stay tagged, the transaction filter and reports still list it, and a hidden tag already on the item being edited stays in its form, checked, so editing something else does not strip it ([#373](https://github.com/otherworld-dev/Budget/issues/373))
- **An account can be closed.** An old bank account you no longer hold can be marked closed from the **Advanced** section of its edit dialog. It keeps every transaction and still counts in reports, the dashboard and net worth, but it no longer appears in any picker for new activity — the transaction and quick-add forms, transfers, bills, recurring income, imports, import rules, bank-sync mappings, savings goals and pension contributions. Pickers that filter history keep listing it, so its past stays reachable, and opening an old transaction that sits in a closed account keeps that account selected, labelled *(closed)*. The accounts page lists closed accounts in a collapsed section of their own, and the account's page shows a **Closed** badge and drops the reconcile and card-payment actions. Closing is refused, with the reason shown in the form, while the balance is not zero, while any transaction is dated after today, or while an active bill, transfer, recurring income, pension contribution, bank-sync mapping or import rule still pays into or out of the account — the message names each one so it can be reassigned first. The standalone quick-add page and the import's account auto-matching skip closed accounts too, the interest accrual job leaves them alone, and the public API's `GET /accounts` gains an additive `closed` field so a capture client can filter on it ([#372](https://github.com/otherworld-dev/Budget/issues/372))

### Fixed
- **Restoring a backup keeps the "exclude from reports" flag.** The restore rebuilt each account field by field and never copied the flag, so every restore since the option was added put excluded accounts straight back into every total, silently. The new closed flag is restored the same way ([#372](https://github.com/otherworld-dev/Budget/issues/372))
- **The account form shows the real reason when an edit is refused.** A refused account update always came back as *"Failed to update account"*, hiding the specific message — including the reload notice a stale page gets when saving a debt. Refusals that carry a reason now reach the form verbatim ([#372](https://github.com/otherworld-dev/Budget/issues/372))
- **The unfinished-update warning now checks the database itself, and names the exact fix.** It used to compare the migration files on disk with the list Nextcloud had recorded as run, and that misses both ways an install can actually be broken: a migration recorded as applied whose column is nevertheless not there, and a migration file that never reached the server. The instance that prompted this had run the recommended `occ app:disable && occ app:enable` to the letter and still could not save a bill, because that only re-runs what is *unrecorded*. The check now reads the live schema and compares it with every column the app writes, lists what is missing by table and column, and - for a change that is recorded but absent - names the precise `occ migrations:execute budget <version>` to re-run it, with the debug toggle those commands need. A column no migration on the server adds is called out as an incomplete install instead. The warning appears on the app's pages, in the admin overview, and in the error a failed save shows, where it now bypasses the "already verified" shortcut because a save just failed. Not being able to read the schema warns about nothing, as before ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **Repair Data no longer deletes both halves of a duplicate pair, and no longer orphans what hangs off a transaction.** Its duplicate cleanup removed rows straight from the database, so any splits, tags, attachments and shared-expense records on a deleted transaction were left behind with nothing to join back to - invisible, and beyond the reach of every cleanup the app has, factory reset included. It also had three detectors flagging the same rows, each free to pick a different keeper: two placeholders written by the same payment share a creation time, so which one counted as "the real payment" came down to sort order, and a pair flagged both ways had both halves deleted - the payment removed along with its duplicate. Deletions now go through the same cascade every other part of the app uses, and a row another finding is keeping is never deleted; anything left ambiguous is simply left for a second run
- **Reconciling an account no longer means ticking your way through the whole ledger.** A first reconciliation has nothing earlier to anchor on, so it starts from the account's opening balance - which means every transaction since has to be ticked before the difference reaches zero. On a real account that was 860 rows at 25 to a page, against an unfiltered list that still included scheduled rows dated years ahead. Starting a session now narrows the list to the account, to transactions dated on or before the statement date, and to rows not already reconciled - those are inside the starting balance already, so ticking one would have counted it twice - and the bar offers **Tick all N transactions up to \<date\>** to do the whole statement in one click, leaving you to untick what your bank has not taken yet. Nothing is written to the transactions until Finish, so it is a starting point to correct from. The **Create adjustment** button no longer appears until something has been ticked, since before that the "difference" is simply the account's entire history, and the starting balance now explains in its tooltip where its number came from. Leaving a session hands the list back unfiltered ([#374](https://github.com/otherworld-dev/Budget/issues/374))
- **Marking a bill paid without recording a transaction no longer leaves it looking due.** Choosing *Don't create any transaction* or linking one that already existed left the pre-created row for the occurrence you had just paid sitting in the ledger, still scheduled - so the bill went on showing as upcoming - and at the same time suppressed the row for the *next* occurrence, so the forecast lost it. One flag was answering two different questions. Recording the payment is now about this payment alone, and whether the next occurrence is pre-created is the bill's own **Create future transaction** setting, which is how skipping an occurrence and editing a bill have always read it. Existing leftovers clear themselves the next time that bill is marked paid. The dialog also now says that the bill moves on to its next due date whichever option you pick ([#376](https://github.com/otherworld-dev/Budget/issues/376))
- **Rows with an empty account column are imported instead of thrown away.** A file that carries its own account column had every row with that cell left blank dropped, even though the import screen had already been told which account the file belongs to - one reporter lost 14 of 27 rows that way, in silence, and only noticed because the balance was wrong. A blank cell now falls back to the account chosen for the import. A cell that names an account which cannot be resolved is still reported rather than guessed at, since that one would misfile the row ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **The importer no longer invents an account out of a file's header row.** With "first row is a header" switched off, the header line is read as data - and because it holds the column titles, its account cell held the word "Account:", which the importer duly created as a real account in dollars. Only a row that would import as a transaction can name an account now, so a header line is ignored the same way the import itself ignores it. New accounts the importer creates also take your default currency rather than always US dollars ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **The import tells you why rows failed instead of pointing at the server log.** A partly failed import said "%n rows could not be imported - check the server log for details" and put the actual reasons in the browser console, where nobody looks - and on an instance whose logging is misconfigured, or where the admin cannot read the log at all, there was nowhere left to find out. The reasons now open in a window as soon as the import finishes, one line per reason with the rows it applies to, so fourteen rows failing the same way read as one problem rather than fourteen ([#333](https://github.com/otherworld-dev/Budget/issues/333))

## [2.47.0] - 2026-08-29

### Added
- **The import screen can be told which character encoding a statement uses.** Some files simply cannot be identified from their contents: every single-byte encoding accepts every possible byte, so an undeclared Cyrillic export is indistinguishable from a Western European one and any automatic answer is a guess. The mapping step now carries a **Character Encoding** picker, listing Western European, Central European, Cyrillic, Greek, Turkish, Hebrew, Japanese, Chinese and Korean options alongside Unicode, with the detected encoding named in the hint beneath it. It sits directly above the preview, so a wrong guess is visible as mojibake and correcting it redraws the columns and preview immediately. Uploads are now kept exactly as they arrived rather than converted on the way in, which is what makes the choice reversible — previously the original bytes were discarded at upload and a bad guess could not be undone ([#371](https://github.com/otherworld-dev/Budget/issues/371))

### Fixed
- **A statement that isn't UTF-8 is no longer read as Latin-1 regardless.** Files that aren't UTF-8 were run through a list of fallback encodings, but the first entry accepts every possible byte, so it always matched and the rest were never reached — every such upload was decoded as Latin-1 whatever it actually was, turning a Cyrillic statement into `Ïÿò¸ðî÷êà` and a Japanese one into `ûÀ;út;àz`, with no error to say anything had gone wrong. A file that declares its own encoding is now believed: OFX states it in its header and camt XML in its declaration. Anything undeclared falls back to Windows-1252 rather than ISO-8859-1 — the two agree except over the range holding the curly quotes, dashes and euro signs statements are full of. Converted XML also has its declaration corrected to match its new contents, which previously made the parser decode the file a second time and produce exactly the corruption the conversion was there to prevent. Note that an undeclared file in a non-Western encoding still can't be identified from its bytes alone — single-byte encodings are indistinguishable, and testing for the multi-byte ones proved worse than not trying, since ordinary German, Spanish and French text validates cleanly as GB18030. That case needs an encoding picker on the import screen ([#371](https://github.com/otherworld-dev/Budget/issues/371))
- **Statements written in your own language import again.** A CSV, OFX or QIF holding a decent amount of non-ASCII text was refused outright as *"File appears to be binary"* — which took in Cyrillic, Greek, Hebrew, Arabic and CJK statements wholesale, and caught plain accented Latin too, so a French or Spanish export could trip it as easily as a Russian one. The binary check allowed the first byte of a multi-byte UTF-8 character but not the bytes that follow it, and every non-ASCII character has at least one, so roughly half the bytes of a Cyrillic file were counted as unprintable against a 10% limit. High bytes are simply what non-English text looks like, in UTF-8 and in the older 8-bit encodings banks still export, so they no longer count against a file at all; genuine binaries are caught by their null bytes and control characters, which text does not contain. Reported with a diagnosis and a fix by @ba1amut ([#369](https://github.com/otherworld-dev/Budget/issues/369))
- **"Auto-pay when due" can be switched on while editing a bill.** The checkbox needs a pay-from account, and the only thing that worked that out hung off the account dropdown's own change event — but opening a bill fills that dropdown from code, which fires no such event. So every existing bill opened with auto-pay greyed out, however long it had had an account, and the only way to reach the checkbox was to re-pick the account by hand. Creating a bill was unaffected, which is why it went unnoticed. The state is now recomputed whenever the form opens ([#370](https://github.com/otherworld-dev/Budget/issues/370))
- **Editing a bill shared with you no longer strips its category and pay-from account.** Sharing is granted per type, so a bill can be shared while the account it pays from is not — and both dropdowns can only list what you are allowed to see. The form silently fell back to "No specific account", and saving submitted that as *no account*, wiping the setting off the owner's bill; the same went for an unshared category. The real values now stay selected, shown as **Unavailable (not shared with you)** so it is clear why they cannot be changed, and they survive the save untouched. Auto-pay is also refused server-side when a bill would be left switched on with nothing to pay from — a pairing the create path has always rejected ([#370](https://github.com/otherworld-dev/Budget/issues/370))

## [2.46.0] - 2026-08-29

### Added
- **A Money Flow diagram shows where the money went.** Reports gains a **Money Flow** type that draws the period's cash as a flow diagram: income categories stream into a central Cash Flow node, which fans out into your expense categories and their subcategories, with what's left shown as a Surplus band — or a Deficit feeding in when spending exceeded income. Amounts label every node, category colors carry through, and the usual period and shared-account filters apply ([#366](https://github.com/otherworld-dev/Budget/issues/366))

### Fixed
- **Bills and income shared with you can be opened again.** Opening a bill your partner created failed with *"Failed to load bill"*, and so did every action on it: editing, deleting, marking it paid or unpaid, skipping a payment, and the **Record transaction** repair. Sharing grants visibility, not identity, but each of those looked the bill up as the person clicking rather than as its owner, so the app approved the action and then could not find the bill to carry it out (a `DoesNotExistException` in the log). Bill actions now run against the bill's owner, so a shared bill behaves like one of your own, and **Mark Unpaid** is offered on shared bills for the first time. Shared recurring income had the identical fault and is fixed with it, and its **Mark received** action — which had no permission check at all, only the scoping that made it fail — now refuses a read-only share properly ([#368](https://github.com/otherworld-dev/Budget/issues/368))
- **A transfer between accounts shared with you now completes.** Creating a transfer in an account owned by someone else booked both sides and then failed to join them, leaving two unconnected transactions behind every attempt and putting the raw database query on screen as the error message. Both rows belong to the account's owner, while the linking step went looking for them as the person clicking. Linking, unlinking and **Create and link** now work across shared accounts, and a transaction you cannot reach reports itself as not found — which also means it reaches the log, where this failure left no trace at all ([#368](https://github.com/otherworld-dev/Budget/issues/368))

## [2.45.0] - 2026-08-29

### Added
- **Bi-weekly schedules can be anchored to a date.** Bi-weekly income, bills and transfers used to lock onto whichever week you happened to create them in — pick "every other Friday" and the app silently decided *which* Friday from the creation date, with no way to say "no, the other week" ([#363](https://github.com/otherworld-dev/Budget/issues/363)). Transfers were worse off still: the form only offered a day-of-month field, which means nothing to a bi-weekly schedule ([#364](https://github.com/otherworld-dev/Budget/issues/364)). Income now takes a **First payment date** for weekly and bi-weekly frequencies, and the transfer form gains the same start-date field bills have had — the date pins both the weekday and the week, and every occurrence lands a clean 14 (or 7) days from it, whether the date you give is in the past or the future. While a start date is set the weekday field follows it and locks, so the form cannot claim a different day than the schedule runs on. Note for existing bills and transfers: a start date you set before this release only delayed the first occurrence; from now on it anchors the schedule, so a weekly or bi-weekly bill with a start date will settle onto that date's weekday and week
- **Bills can be marked unpaid.** Marking a bill paid by mistake was final: the Undo button lived in a ten-second toast, and once it was gone nothing could revert the paid state — deleting the payment transaction left the bill still claiming to be paid ([#365](https://github.com/otherworld-dev/Budget/issues/365)). Every payment now stores what it changed, so a **Mark Unpaid** action on the bill reverts the most recent one properly: the due date rolls back, a one-time bill comes back to life instead of staying vanished, a statement-amount bill gets its exact amount back (which cannot be recomputed after the fact), and the payment transactions are cleaned up — including when you already deleted one of them yourself. Auto-paid and import-matched bills get the same revert, which the toast never offered them — a payment that was linked to an imported transaction unlinks it rather than deleting money that genuinely left your bank. Recurring transfers can be reverted too, from the Transfers view. The stored revert applies to the most recent payment only, and editing the bill's amount or schedule discards it — reverting would otherwise restore values from before your edit

- **CSV files without a header row can be imported.** The importer always treated the first row as a header and silently ate it — a headerless export lost its first transaction with no way to say otherwise. A **First row is a header** toggle (on by default, matching the old behaviour) now controls it, columns are matched by position, and blank or duplicate header cells get translated "Column N" placeholders in the mapping dropdowns instead of untranslated internal names. Saved templates keep working: they store your file's real header names where they exist, so they survive language changes and column reordering. Templates saved from files with duplicate blank headers ("Column N (2)") need their columns re-picked once. Contributed by @Saviq ([#367](https://github.com/otherworld-dev/Budget/pull/367))
- **The database-updates warning reaches the admin overview.** The check that detects the app's own migrations never having run (the "Unknown column" trap, [#333](https://github.com/otherworld-dev/Budget/issues/333)) now registers as a proper Nextcloud setup check, so it appears under Settings > Administration > Overview and in `occ setupchecks` — visible to the admin who can actually run the fix, not just to whoever next opens the app

### Fixed
- **A category drill-down into subcategories now says so.** Opening a parent category's transactions (from Category Details or a chart slice) applies the parent plus its subcategories, but the filter panel could only display the parent — and picking the parent to narrow down to just it did nothing. The category dropdown now shows a combined entry like "Groceries + 2 subcategories" for the applied scope, and choosing the plain parent genuinely narrows to it ([#361](https://github.com/otherworld-dev/Budget/issues/361))
- **The bills list stops fetching every dead bill.** Keeping paid one-time bills reachable for Mark Unpaid meant fetching the whole bill history and discarding most of it in the browser. The server now returns active bills plus the revertible ones directly, so the payload stays small however old the install ([#365](https://github.com/otherworld-dev/Budget/issues/365))
- **A category's count badge and its panel agree on damaged rows.** A row carrying both its own category and split parts (the old bulk-edit damage) was excluded from the tree's count badge but still listed in the Category Details panel — off by one on the same screen. The panel now applies the same rule; Repair Data remains the way to fix the rows themselves ([#360](https://github.com/otherworld-dev/Budget/issues/360))
- **The split flag's grey states are resolved once and for all.** Two damaged states have haunted long-lived databases: rows from before the flag existed (held NULL), and rows whose restore claimed they were split while the parts never made it into the old backups ([#351](https://github.com/otherworld-dev/Budget/issues/351)). A one-time update resolves every such row from the parts table — the single source of truth — and restores now do the same, so the states cannot return. This fixes three real casualties: **rule runs categorize legacy transactions again** (they had started skipping every pre-2026 row while reporting success), **assigning a category to a damaged row now sticks** instead of silently vanishing while the row stayed listed as uncategorized forever, and the Uncategorized filter no longer offers up split parents whose categorisation is exactly how such rows were created ([#360](https://github.com/otherworld-dev/Budget/issues/360))
- **Find Duplicates no longer loses a next-day duplicate at a group boundary.** Groups anchor on their first transaction so distinct purchases cannot chain together — but a pair one day apart could straddle two groups and the second copy went unreported entirely. Rows near the boundary are now carried into the next group, so every pair within the window is reported together and the no-chaining rule still holds ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **A savings goal that has gone backwards shows an empty bar, not a full one.** The Savings view's goal list was the last progress bar without the negative clamp the others got in v2.44.2 — withdrawals exceeding deposits painted the bar completely full
- **The Category Trends tile sticks to expense categories.** It relied on a side effect of the old one-direction totals to keep income categories out; with netted figures an income category could slip into the spending list. It now filters by category type explicitly
- **The database-updates warning can no longer be silenced by a mid-deploy race.** If the check ran at the exact moment app files were being replaced, a failed directory read followed by a successful one within the same page load could record the version as verified while updates were genuinely pending — permanently hiding the banner on exactly the instance it exists for. The verified marker and the pending list now come from the same scan
- **Editing a bi-weekly bill no longer silently shifts which week it falls in.** The consistency check that runs on every edit recomputed the due date "from today", so changing an amount or a note in the off week flipped the schedule's parity — the bill quietly moved a week. With a start date set, the schedule now recomputes from its anchor, and an unrelated edit can never move it ([#363](https://github.com/otherworld-dev/Budget/issues/363), [#364](https://github.com/otherworld-dev/Budget/issues/364))

## [2.44.2] - 2026-08-28

### Fixed
- **The Budget page's *Spent* really does net refunds now.** v2.44.0 said a refund comes off what you have spent, and it did — on the budget report, the dashboard tiles, the alerts and the digest. The Budget page itself reads a different query, which kept the old one-direction sum, so the very page the issue was reported against still showed $216.90 where Category Details showed $58.29. That query now nets the same way as everywhere else. A month whose refunds exceed its spending shows the true negative figure instead of being flipped into looking like money spent, and its progress bar sits empty rather than painting full — on the dashboard's Budget Progress tile and the savings-goal tiles too, where a negative used to render as a completely full bar. Changing a category's budget period also refreshes its row with the right direction and the selected month, instead of flipping an income category's Spent to a large negative until the next reload ([#361](https://github.com/otherworld-dev/Budget/issues/361))
- **"View All Transactions" on a category lists the transactions its figures are built from.** The button quietly filtered to money-out only (money-in for income categories), so an expense category's refunds were missing from the very list the netted figures above it summarise — the panel said $58.29 and the list it opened could only add up to $216.90. It also ignored the panel's period and account selection, listing everything ever recorded. It now applies no direction filter and opens scoped to the same date window and account the panel is showing ([#361](https://github.com/otherworld-dev/Budget/issues/361))
- **The transaction filters panel shows the filters that are actually applied.** Arriving at the Transactions view through a category's "View All Transactions" or a chart drill-down replaced the applied filters but left the panel's controls showing whatever they held before, so the list and the dropdowns above it disagreed — and because any change to one control re-reads all of them, a stale control could silently re-apply an old filter. The panel now rewrites every control whenever the filters are set for you, clearing the ones that no longer apply ([#361](https://github.com/otherworld-dev/Budget/issues/361))
- **The last places that ignored split transactions now count them.** A split carries its categories on its individual parts, and five surfaces were still reading the transaction's own category, which a split never has. **Year over Year** compared a year of split receipts against a year that predated splitting and called the difference a collapse. The **Forecast's category trends** dropped every split into *Uncategorized* and showed nothing against the categories the money actually went to. The **count beside each category** on the Categories page read 0 for a category funded entirely by splits, next to a panel listing its transactions. **Find Duplicates** showed a dash where the category belonged. And a **CSV export with no category filter** left the Category cell empty on exactly the transactions someone had taken the trouble to itemise -- it now names them, and a category is named once however many parts of the receipt went to it ([#360](https://github.com/otherworld-dev/Budget/issues/360))
- **Find Duplicates no longer chains separate purchases into one giant "duplicate" group.** Each candidate was compared against the previous row added to the group rather than the first, so five identical-amount purchases a few days apart -- a regular coffee order, a repeated fare -- linked end to end into a single group spanning far more than the 3-day window, and the tool told you to delete transactions that were nothing of the sort. A row now joins a group only when it is within the window of the group's first transaction ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **Deleting a category no longer leaves split parts pointing at it.** The delete guard is deliberately blind to splits (a category used only by split parts must stay deletable), but nothing cleaned those parts up afterwards, so they kept referencing a category id that no longer existed. Deleting a category -- with or without reassigning its transactions -- now degrades its split parts to uncategorized, which is what the reassignment already did for ordinary transactions. Find Duplicates also names a split **Split** now instead of showing a dash ([#360](https://github.com/otherworld-dev/Budget/issues/360))
- **Splits from before the split feature existed are counted once, everywhere.** A transaction whose split flag was never written -- imports predating the column, and backups restored from those versions -- was in a grey state: some queries treated it as a split, others as an ordinary transaction, so depending on the screen its money was counted twice, or not at all, or it was offered up for categorisation, which is how a transaction ends up claiming a category *and* carrying its own breakdown. Every query pair now agrees on one rule -- a transaction with split parts counts through its parts, full stop -- covering the budget carryovers, the monthly report, Year over Year, the forecast, per-account totals, uncategorized listings and rule runs. Restoring a backup now re-marks the transactions that actually received split parts, whatever the archive claimed, and the very large id lists a restore or a year-long report can produce are processed in batches instead of one oversized query ([#360](https://github.com/otherworld-dev/Budget/issues/360))
- **The app now notices when its own database updates never ran, and says so before anything fails.** If Nextcloud replaces the app's files without finishing the upgrade, the database changes that came with the new version are skipped. Nothing looks wrong -- reading data does not touch the new columns -- and then the first thing you save fails with a database error nobody can act on. Every page now checks whether any of its database updates are missing and, if so, shows a banner naming how many and the command an administrator can run to finish them. Checking costs nothing once a version has been confirmed complete, and the banner clears itself as soon as the updates are applied ([#333](https://github.com/otherworld-dev/Budget/issues/333))

## [2.44.1] - 2026-08-28

### Fixed
- **When the app's update has not finished, the app now says so and how to finish it.** If Nextcloud updates the files but never runs the app upgrade, the migrations that add new columns never run -- the app carries on reading fine, because reads do not notice a missing column, and then the first thing you save fails. Until now that surfaced as the database's own words, "Unknown column 'amount_type'", which is accurate and no use to anyone. Any missing column or table now comes with the command that fixes it: `occ app:disable budget && occ app:enable budget`. Reproduced against MariaDB, where neither `occ upgrade` (which upgrades the server) nor `occ app:update` (which looks for a newer release in the app store) does anything about it ([#333](https://github.com/otherworld-dev/Budget/issues/333))

## [2.44.0] - 2026-08-26

### Added
- **Dashboard tiles can follow your budget period.** Spending by Category, Top Spending Categories and Budget Progress gain a **Current budget period** date range in their gear settings, which tracks the **Budget start day** you set in Settings. If your money arrives on the 25th, the tile now covers the 25th to the 24th like the rest of the budget surfaces do, instead of cutting your cycle in half at the month boundary. Spending by Category's header chip names the days it is actually showing — "25 Aug – 24 Sept" — rather than repeating the setting back at you. The other tiles are unchanged: a balance-history chart and the income-vs-expenses series cover a span rather than one cycle, so the option is not offered there ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **Cash Flow Forecast and Year-over-Year now actually draw.** Both tiles have been in the Add Tiles menu with a card, a chart area and a working server request behind them — and no code to draw the result, so they sat blank however long you waited. Both are off by default, which is why this went unnoticed. Cash Flow Forecast now plots your projected balance month by month, starting from today's balance so each step reads as a change, with that month's income and expenses in the tooltip; choose **Next 3 / 6 / 12 months** in its gear settings. Year-over-Year plots income against expenses for each of the **last 2, 3 or 5 years**, matching the chart on the Reports page so the two cannot disagree ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **The bills tiles let you choose how far ahead to look.** Upcoming Bills and Bills Due Soon now take a **Look ahead** setting of the next 30, 60 or 90 days. Upcoming Bills previously showed whatever came first with no horizon at all, and Bills Due Soon was fixed at 14 days. Both still include bills up to a week overdue, so an unpaid bill does not vanish from the tile that exists to chase it — Upcoming Bills previously had no such cutoff and would show a bill overdue by months right alongside this week's, and now drops anything more than seven days overdue the same way Bills Due Soon already did ([#333](https://github.com/otherworld-dev/Budget/issues/333))

### Fixed
- **"Last 30 days" on a dashboard tile now means the last 30 days.** It meant the month so far: on the 24th you saw 24 days, and on the 1st of a month the tile charted a **single day**. "Last year" behaved the same way — the year so far, so on 3 January it showed three days. This is why a tile could flatly disagree with the budget alerts sitting above it on the same screen, and it hit anyone whose spending does not line up with the calendar month hardest, because the biggest bills of the cycle fell outside the window entirely. Affects Spending by Category, Top Spending Categories and Budget Progress. "Last 90 days" and "Last 6 months" were near enough but drifted by a day around month ends — six months back from 31 March landed on 1 October — and are now exact ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **Every Date Range dropdown on the dashboard now does something.** Ten tiles offered one and ignored it: you could pick a range, it saved, and the tile carried on showing its own hardcoded window. **Large Transactions** had no date filter whatsoever — it ranked your biggest transactions over all time — and now honours the range. **Weekly Spending** was pinned to the last 7 days, and its daily average divided by 7 regardless; both now follow the range you pick, and its label — which always read "This week" — now names the range it is actually showing. That default week is now an explicit **Last 7 days** setting rather than a hardcoded one, so it is both the tile's starting point and a choice you can change like any other range. **Category Trends** compared this calendar month against last, and now compares the range you chose against the equal-length stretch immediately before it, so the two figures are like for like at any range. Where a range could never apply, the dropdown is gone rather than lying: **Monthly Comparison** is this month against last by definition, **Debt Chart** is a payoff projection with no window, and **Income Tracking**'s headline is a monthly rate that cannot vary with one ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **The Cash Flow Forecast tile was asking the server for the wrong thing.** It sent a `days` value the forecast endpoint does not accept, so the parameter was discarded and the default horizon used every time ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **When something fails to save, the app now tells you why.** Errors across the app showed a fixed message -- "Failed to create bill", "Failed to save transaction" -- whatever had actually gone wrong, so a validation problem and a database problem looked identical and neither was actionable. Where a failure comes from the database the server already attaches a short, sanitised description of it, a missing column for instance, specifically so the cause is visible to people who cannot read their server's log. Nothing in the interface was reading it. That description now appears alongside the message everywhere a save, delete or update can fail -- transactions, accounts, categories, bills, rules, pensions, assets, transfers, income and bank sync ([#362](https://github.com/otherworld-dev/Budget/issues/362))
- **Bills with a statement or minimum-payment amount explain themselves when rejected.** Those amount types only work on a transfer pointing at a credit card, and the two rules enforcing that were being replaced by the generic "Failed to create bill" instead of being shown. Genuinely unexpected failures still stay generic ([#362](https://github.com/otherworld-dev/Budget/issues/362))
- **Repair Data can clear the stray categories off your split transactions.** The rows the old bulk edit and the rule runs left behind are still there, each claiming a category it should never have had. *Settings > Repair Data* gains **Split Transactions Carrying a Category**, listing every one it finds with the category currently stuck to it. Repairing removes only that stray category: the split stays a split, and every part of it is left exactly as it was. Genuine splits, ordinary transactions, and a transaction explicitly marked unsplit are all left alone, and the scan drains to empty once run rather than reporting the same rows forever ([#360](https://github.com/otherworld-dev/Budget/issues/360))
- **Rules no longer break a split transaction by categorising it.** A split's categories live on its parts, and its own category is deliberately left empty -- so writing one onto it produces a row that claims a category *and* carries its own breakdown, which every per-category total then counts twice. Bulk edit was stopped from doing this a while back, but **Run rule now** and **Run group rules** write straight to the database and went around that guard, so rules were still quietly creating the damage. A rule now leaves a split's category alone while still applying everything else it does -- vendor, notes, tags and the rest -- so splits stay covered by your rules. The preview and the results list name such a row **Split** instead of showing it as *Uncategorized*, which read as a change that was never going to happen ([#360](https://github.com/otherworld-dev/Budget/issues/360))
- **A transaction damaged by the old bulk-edit bug is no longer counted twice.** Before it was fixed, "filter by Uncategorized, select all, set a category" wrote a category onto split transactions without removing the parts underneath, leaving rows that claim to be in a category *and* carry their own breakdown. Nothing has ever cleaned those up, so they are still sitting in databases -- and the queries behind Spending by Category, the Reports charts and the Category Details panel added up both, reporting a split receipt at its full amount **plus** each of its parts, and counting it as two transactions. A category could therefore show more spending than the transactions underneath it actually came to. Each transaction is now counted once, through its parts where it has them ([#360](https://github.com/otherworld-dev/Budget/issues/360))
- **Budgets count the money you spent through a split.** A split transaction holds no category of its own -- its categories sit on the individual parts -- and the query behind every budget figure only ever looked at the transaction's own category. So a receipt split between Groceries and Household added nothing to either budget: the progress bars read low, *remaining* read high, and the budget report agreed with them. Budget **alerts** have counted split money since they were added and the spending charts since v2.33.0, so a category could raise an over-budget alert while the bar right next to it showed room to spare. Affects Budget Progress, Budget Breakdown and Budget Remaining on the dashboard, the Budget view, Reports > Budget and its CSV and PDF, the scheduled monthly report email, and the *Unusual spending* section of the digest along with its notifications. Splits restored from a backup made before v2.41.0, which lost the flag marking a transaction as split, are counted too, and a transaction damaged by the old bulk-edit bug -- which stamped a category onto a split parent without removing its parts -- now counts through its parts rather than dumping the whole receipt into the one category it was stamped with ([#360](https://github.com/otherworld-dev/Budget/issues/360))
- **A refund now comes off what you have spent.** *Spent* on the Budget page counted only money going out, so a bill that was refunded, a returned purchase or a reimbursed expense left the category looking fully spent -- a $216.90 phone bill with $158.61 credited back read as $216.90 spent, and the bar sat at 100% over a $120 budget. It now reads $58.29, which is the figure **Category Details has always shown for the same category**: the two screens disagreed, and the budget was the one that was wrong. The same net figure now feeds Reports > Budget and its exports, the Budget Progress, Budget Breakdown and Budget Remaining tiles, the budget alerts -- which is what stops a category raising an over-budget alert while the bar beside it shows room to spare -- and the *Unusual spending* digest, where a purchase you sent back no longer reads as a spike. **Income categories** are measured by what came in, with anything paid back out subtracted; Reports > Budget was previously asking for money-out on those too, so an income category with a budget reported nothing against it ([#361](https://github.com/otherworld-dev/Budget/issues/361))
- **A split transaction on the dashboard names the categories you sorted it into.** Recent Transactions read each row's own category, and splitting a transaction moves the categories onto its individual parts -- so however carefully a receipt had been divided up, the tile called it *Uncategorized*. It now names the categories the parts went to, with a coloured dot for each and the part-by-part breakdown on hover, the way the transactions list and the account register have since v2.43.1. Where the tile is too narrow for all of them the names run to an ellipsis rather than pushing the amount off the row, and a split that arrives without its parts is called a **Split**, which is at least true ([#360](https://github.com/otherworld-dev/Budget/issues/360))

## [2.43.1] - 2026-08-25

### Fixed
- **Filtering by a category now finds the split transactions that spent in it, at the amount that belongs to that category.** A split transaction has no category of its own — its categories live on the individual parts — so filtering the Transactions list to a category matched none of them, and the only way to see a split at all was Type = Split with All Categories. The spending charts, meanwhile, have counted split money since v2.33.0, so clicking a Spending by Category slice took you to a list that was missing some of the money the slice was made of. Those rows now appear, marked **Split part**, and the Amount column shows the share belonging to the category you filtered by with the whole transaction named underneath — so the total at the foot of the list matches the slice you came from. The share is what the CSV export writes too, with the whole transaction in a new trailing **Split of** column, and the Amount cell on those rows is no longer editable in place, because the figure is set by the split rather than by the row (open the transaction to change it). The same applies to the transaction list inside an account, and to `GET /api/v1/transactions?categoryId=`, where such a row gains a `split_amount` field — total that rather than `amount`, or every category the transaction touches gets credited the whole receipt ([#359](https://github.com/otherworld-dev/Budget/issues/359))
- **Category Details counts and lists split transactions.** A category funded entirely by splits read as £0 and no transactions on the Categories page while the Budget view and the reports showed the real figure. Total Spent, the Transactions count, the Average, the Monthly Spending chart and the Recent Transactions list now all count split allocations, and a split is listed at its share of the transaction rather than the whole of it. A transaction with two of its parts in the same category is still counted once ([#359](https://github.com/otherworld-dev/Budget/issues/359))
- **The panel's figures and its transaction list now cover the same categories.** The count rolled up a category's direct children while the list rolled up none, and neither reached a grandchild, so a parent category could report more transactions than it was able to show — which is how this was noticed. Both now cover the whole subtree, minus any branch flagged out of reports. The list also gained a tiebreaker for transactions sharing a date, which previously made *which* of them you saw arbitrary, and now leaves out accounts flagged out of reports, which the figures above it were already leaving out ([#359](https://github.com/otherworld-dev/Budget/issues/359))
- **The View All Transactions button on Category Details works.** It had no handler at all and did nothing when clicked. It now opens the Transactions view filtered to that category and its subcategories, and filters to income rather than expenses when the category is an income one ([#359](https://github.com/otherworld-dev/Budget/issues/359))
- **Split transactions restored from an old backup are counted again.** Backups made before v2.41.0 lost the flag marking a transaction as split, and the report queries tested that flag rather than the parts themselves, so restored splits went missing from category spending. The queries now tolerate the flag being unset ([#359](https://github.com/otherworld-dev/Budget/issues/359))
- **Deleting a transaction now takes its splits with it, and the ones left behind over the years are cleared out.** Deleting a transaction removed its tags, its shared-expense entries and its receipt references, but never the parts of a split — and two paths removed a transaction without cleaning up anything at all: dropping a duplicate scheduled bill payment, and deleting a bill along with the payments it had scheduled. Since a bill with a split template puts real split parts on every payment it generates, those two accounted for most of it. The leftovers were unreachable — no screen, report or total could see them, and nothing could remove them either, because every cleanup routine (including *Factory Reset*) finds these rows by looking up the transaction they belong to, and theirs was gone. So they simply accumulated for the life of the install: on one long-lived test database, **46 of 79 split rows were dead**. Every delete now goes through one shared cleanup, and updating clears out whatever has already collected — split parts, and receipt references, which leaked the same way. **Receipt files in your Nextcloud Files are not touched**, only the references pointing at transactions that no longer exist ([#359](https://github.com/otherworld-dev/Budget/issues/359))
- **A category name containing a quotation mark no longer breaks the split tooltip.** The per-part breakdown shown when hovering a split's category was built without escaping the names it put in it ([#359](https://github.com/otherworld-dev/Budget/issues/359))

## [2.43.0] - 2026-08-24

### Added
- **Liability accounts now ask what a positive balance means instead of guessing.** Editing a credit card, loan, mortgage or line of credit shows an **Amount owed** field that takes a plain positive number — the app adds the minus sign — with a separate **This account is in credit** tick for the case where you have overpaid and the lender owes you. Switching an account between a debt type and a savings type converts the figure for you and shows the resulting current balance before you save. Creating a liability works the same way. The choice is recorded with the account, so an export and restore keeps it ([#353](https://github.com/otherworld-dev/Budget/issues/353))
- **Several CSV columns can feed one text field.** Banks often split what belongs together — a merchant column and a details column, say, or a reference spread over two. On the import mapping step, Description, Notes, Vendor and Reference are now checklists: tick every column that belongs in the field and the values are joined with a comma, in the order the columns appear in the file, with blank cells skipped. The same works for those four fields on OFX, QIF and camt files, and a saved import template keeps the whole selection. A single ticked column imports exactly as it always has, so re-importing an overlapping statement still recognises its transactions. Thanks to @Saviq for the feature ([#355](https://github.com/otherworld-dev/Budget/pull/355))
- **Category trees can be exported and imported.** The Categories page has Export and Import buttons next to Add Category. Export downloads your whole tree as a readable JSON file; Import takes that file back, or a CSV of `Parent > Child` paths, shows exactly what would be created before anything is written, and leaves categories that already exist untouched while adding whatever is missing underneath them. Handy for backing up a carefully built structure, sharing it, or having a spreadsheet or an AI assistant draft one and loading it in a single step ([#354](https://github.com/otherworld-dev/Budget/issues/354))

### Fixed
- **Editing a loan or credit card no longer turns your debt into an asset.** Typing your statement balance as a positive number into the Opening Balance field stored it as a positive number, which the app reads as "the lender owes you this" — so a £5,000 loan quietly added £5,000 to your net worth instead of subtracting it, a £10,000 swing, and every later recalculation re-derived the wrong balance from it. Nothing on screen said so. Positive balances on a debt stay supported, because a genuine overpayment is a real thing, but the app now asks which you mean rather than reading it off the sign. **If this already happened to you, Settings › Repair Data will find it**: run *Scan for Issues* and the new *Debts Recorded as Being in Credit* section lists every affected account with what it reads now and what it will read afterwards — untick any you really have overpaid, and those are recorded as genuine credits and left out of future scans. Two related consequences are fixed alongside it: an account you have overpaid no longer appears in the debt payoff planner as something to pay off, and it no longer counts towards Total Liabilities on the Accounts page, where it was pulling net worth down by twice the credit ([#353](https://github.com/otherworld-dev/Budget/issues/353))
- **An account edit that does not touch the opening balance no longer rewrites the balance.** Renaming an account, changing its institution or ticking a checkbox resubmitted the opening balance every time, so an unrelated edit depended on that value round-tripping through the form perfectly. It is now sent only when you actually change it ([#353](https://github.com/otherworld-dev/Budget/issues/353))
- **Reopening a split transaction no longer scrambles its parts, and saving it no longer throws them away.** A split of 10 into 1, 3 and 6 came back as 1, 9.00 and 0.00 — the second part had swallowed the rest and the third was empty. The parts were always safe in the database; the editor was overwriting them as it drew them. It fills the last row automatically with whatever is left over, and it was doing that after adding *each* row, so every stored amount was recalculated away the moment the next row appeared. It now draws all the rows first and works out the remainder once, which is what it should have been doing. **If you saved a transaction from that scrambled view, the parts you saw are what got stored** — the third one was dropped for being 0.00, quietly, because the total still added up. Worth re-checking any split of three or more parts you edited recently; their categories will have been wrong in reports for the months involved. Splits of four or more parts had a second symptom — Save appeared to do nothing at all, with no message — which is fixed by the same change ([#358](https://github.com/otherworld-dev/Budget/issues/358))
- **Filtering transactions by Uncategorized no longer lists your split transactions.** A split transaction has no category of its own by design — its categories live on the individual parts — and the filter was reading that as "not categorised yet", so every split you had ever made turned up in a list meant for things needing attention. Split transactions are now left out of it, and out of the dashboard's uncategorised list and the "only uncategorised transactions" option when running import rules, which read the same way. **The bulk-edit consequence is the one worth knowing about:** filtering by Uncategorized, selecting all and setting a category used to write that category onto the split transactions caught up in the list, after which they were counted twice in reports — once for the whole transaction and again for each of its parts. Setting a category on a split transaction is now ignored rather than obeyed; unsplitting one still assigns a category as it always has ([#356](https://github.com/otherworld-dev/Budget/issues/356))

## [2.42.0] - 2026-08-21

### Added
- **Receipts can be filed wherever you keep your app data.** Uploaded receipts have always landed in `Budget/Receipts/<year>/<month>/` in your Files; a new **Receipts folder** setting lets you point that anywhere inside your own Files instead — `Applications/Budget`, say, to sit alongside other apps' folders. The year and month subfolders are still created underneath, and receipts attached before the change stay exactly where they are: the app never moves or deletes your files. Applies to uploads from the web form, the API and receipt scanning alike ([#352](https://github.com/otherworld-dev/Budget/issues/352))
- **Bank statements in camt.053 XML can now be imported.** Many European banks — Swiss ones in particular — export statements as ISO 20022 `camt.053` (and intraday `camt.052`) XML rather than CSV or OFX. Drop one on the Import page and it behaves like an OFX file: every account in the statement is listed with its IBAN, auto-matched to the account of yours carrying that IBAN, and routed there. The parser reads what the payer wrote (the remittance text), who the other side was (the counterparty, which becomes the vendor), the bank's own entry text, and the transaction type code, and a batch entry such as a collective payment is split into its individual transactions with their own counterparties. Duplicate detection uses the bank's own entry reference — more reliable than the CSV content hash — except where a bank stamps the same reference on every entry, in which case the hash is used rather than collapsing the statement into one transaction. Every camt.053 schema version parses, including files with the namespace stripped ([#350](https://github.com/otherworld-dev/Budget/issues/350))

## [2.41.0] - 2026-08-19

### Added
- **The Help & Docs page now says how to support the project.** A small section with the GitHub Sponsors and PayPal links — the same ones listed on the app store — for people who installed the app and never see either. The floating help panel carries the links too. Nothing nags: it sits in Help, and the app works fully without donating
- **A recurring transfer can now pay a credit card the way the card itself would, with the amount resolved fresh at every payment.** Card payments have always been representable as recurring transfers, but only at a fixed amount — useless for a bill that is different every month, which left people faking it with duplicate bills or typing the figure in by hand each time. A transfer whose destination is a credit card (or line of credit) now offers an **Amount type** choice mirroring what card issuers offer: *Fixed amount* as before; *Statement balance*, which pays what was owed as of the due date — everything charged since the previous due date plus any remainder an underpayment carried forward, with later charges rolling to the next statement; *Current balance*, which clears everything owed at the moment of payment; or *Minimum payment*, which pays the minimum set on the card's account (never more than is actually owed). The figure is worked out from the card's own ledger when you mark the payment made (or auto-pay makes it), so it is never stale; the amount shown on the transfer between payments is the last one resolved, and the pre-booked next occurrence carries it as the forecast estimate. Reminders, the bills calendar and auto-pay all work unchanged, because the payment *is* an ordinary recurring transfer. The card's own account page joins in: a **Statement due day** field on credit-card and line-of-credit accounts records which day of the month the payment falls due — shown on the card's page as account information in its own right — and a **Set up payment** button appears on a card with no payment transfer, opening the form pre-filled with the card and that due day. Once a payment transfer exists, the page shows when the next payment is due ([#347](https://github.com/otherworld-dev/Budget/issues/347))

- **Subscribing to hosted receipt scanning, and managing that subscription, now happen from the settings page.** With the Otherworld relay selected as the scanning provider, the admin settings show the plans with a **Subscribe** button that opens Stripe checkout in a new tab — the licence key is shown once after payment, emailed as a backup, and pasted into the field above. Once a key is saved the block flips to a **Manage subscription** button: your server asks the relay for a billing-portal link tied to that key, so changing plan, updating the card or cancelling needs no separate account and the key itself never reaches the browser. A hand-issued key (a trial, or one minted directly) is told plainly there is no subscription behind it rather than being bounced off a portal that would refuse it ([#537](https://github.com/otherworld-dev/Budget/issues/537))
- **A CSV export of every transaction you're looking at, not just the page on screen.** The account Export button built its file out of the rows the browser had already loaded, so it silently stopped at 50 — a year-end export of 800 bookings produced a file of 50 that looked complete, which is worse than an error. The export is now built on the server from the same filters the view is using, so it covers the whole result set however many pages that is. **The Transactions page gains its own Export button too**, which with no filters set means every booking across every account in one file: previously the only export was per-account, so a club treasurer with three accounts had to stitch three files together. Filters still apply, so you can export one category, one date range or one tag set just as easily ([#344](https://github.com/otherworld-dev/Budget/issues/344))
- **The exported CSV now says which way the money went.** Amounts carry a sign — expenses negative, income positive — so the Amount column totals correctly the moment you drop it into a spreadsheet, rather than adding your outgoings to your income. The Type column reads *Income* and *Expense* instead of the stored *debit* and *credit*. Transfers between your own accounts appear as they always have, one leg of each, which now means they cancel out in the total instead of inflating both sides. The file also gained Vendor, Account, Currency, Reference, Notes and Status columns — enough to do the books from without opening the app ([#344](https://github.com/otherworld-dev/Budget/issues/344))
- **A new Income & Expenses report, for the year-end job of showing what came in and what went out.** Pick it under Reports and you get two tables — income by category and expenses by category — with each side's own total and the net between them, over whatever period you select. It exports to CSV and PDF like every other report, the CSV keeping the two tables as separate labelled sections so a treasurer's spreadsheet can take them straight. Like the other reports it respects accounts and categories you've marked as excluded from reports; unlike the transaction export, which is a plain ledger of what you filtered ([#344](https://github.com/otherworld-dev/Budget/issues/344))
- **The Belarusian ruble (BYN) is now one of the currencies you can pick.** It appears wherever a currency is chosen — the default in Settings, an account's currency, a manual exchange rate — and amounts are written with the symbol after the number (`1,234.56 Br`), as they are in Belarus. Its daily rate is fetched alongside the other fiat currencies, though the historical series is not: the 90-day history comes from the ECB reference rates, which don't cover BYN, so a converted figure for a past date falls back the same way it does for any other currency the ECB doesn't publish ([#343](https://github.com/otherworld-dev/Budget/issues/343))
- **The API can split transactions, so capture apps can categorise receipt items too.** `POST /api/v1/transactions/{id}/splits` sets the parts of a transaction, and `POST /api/v1/transactions` now takes an optional `splits` field so a phone can record the transaction, attach the photo and set the per-item categories in a single request. `/api/v1/ocr/extract` additionally reports the receipt's `subtotal` and `tax`, without which a client could not make the items reconcile to the total — splits must sum exactly, and most receipts print tax on its own line. `GET /api/v1/capabilities` gains `splits_available` so a client can gate its per-item screen on a boolean rather than parsing the version. All four are additions: no existing field was renamed or removed, so clients built against the previous shape are unaffected
- **Receipts with loyalty savings can be split too.** A Clubcard, coupon or multibuy line means the items on a receipt legitimately add up to *more* than you paid — and that gap used to make the whole receipt look misread, so it was refused for splitting and flagged with a mismatch warning. The savings are now read from the receipt and become their own line in the split, at the printed amount but negative, exactly as tax gets its own line. Four shapes now reconcile: items alone, items plus tax, items minus savings, and both together. The mismatch warning still fires when the gap is genuinely unexplained, which is the case it exists for. Two robustness details, because the reader is a vision model that occasionally slips: when it under-reads the savings by a line, the server closes the gap from the printed total so the receipt still splits rather than being refused over a saving it half-missed; and an impossible negative tax or subtotal from the reader is dropped rather than trusted into the arithmetic
- **Turn a scanned receipt into per-item splits.** After a scan, if the items on the receipt add up, the scan box offers to split the transaction into one line per item so each can carry its own category — useful when one shop trip covers groceries, household and a treat. Where the receipt prints tax separately, the tax becomes its own line at the printed amount rather than being smeared across the items, so every figure still matches the receipt in your hand. The offer only appears when the arithmetic actually reconciles (items alone, or items plus tax, equalling the total); a receipt with a discount line or an unreadable item is left as a single transaction instead of producing splits that would be rejected on save. Splits carry categories, not tags — tags remain per transaction
- **Receipts are filed by month and named after the transaction.** They now land in `Budget/Receipts/2026/08/` rather than one folder per year, and an uploaded photo is named `2026-08-05 The Corner Deli 23.77.jpg` instead of keeping whatever the camera or capture app called it (often a UUID). That sorts chronologically in the folder and makes a receipt findable by shop or amount in Nextcloud's own search. Existing receipts are left exactly where they are. A file attached from your own Files keeps its name — it's your file, and renaming it isn't ours to do
- **Receipts can now be attached while you are still adding the transaction.** The Receipts section used to appear only after saving — the attach endpoints need a transaction id — so adding a purchase with its receipt meant save, reopen, attach. Files you choose (or pick from your Files) are now held and listed with an "on save" tag, then attached the moment the transaction is created. If one fails to attach, the transaction is still saved and you are told which — re-submitting would only have duplicated it
- **Scan a receipt straight into the transaction form.** When your administrator has [set up receipt scanning](https://budget.otherworld.dev/docs/receipt-scanning.html), the Add Transaction dialog gains a drop zone: drop a photo on it (or click to pick one) and the date, amount, merchant and a suggested category are filled in for you to check. The photo is attached to the transaction when you save, so a receipt is one action rather than three. The box tells you exactly which fields it filled, how many items it read, and whether those items add up to the total — nothing is saved until you press Save, so a bad read costs a retype rather than a wrong record. Scanning also works when editing an existing transaction, where it only fills fields you have left empty: a scan is a suggestion, never an overwrite. The whole section stays hidden on servers with no OCR provider configured, rather than offering a button that cannot work
- **Receipt scanning can be configured from the command line: `occ budget:ocr`.** Run it bare to see which provider is set, whether a key is stored, and — the useful part — whether the server can actually serve a scan right now. `occ budget:ocr set --provider=custom --endpoint=… --model=…` changes it, and `--api-key-stdin` reads a key from a pipe so it never reaches your shell history. It matters that this exists rather than reaching for `occ config:app:set budget ocr_…`: the raw config route looks equivalent but skips the provider and URL validation, and would store your API key in **plaintext**, since the encryption lives in the app rather than in Nextcloud's config layer. The command takes exactly the same path as the settings page, so a rejected value changes nothing and a key is always encrypted
- **A CSV column can now be mapped to a transaction's Notes.** Bank exports often carry a line of extra information — a payment reference, a booking note, the counterparty's message — that belongs in neither the description nor the reference field, and until now it was simply dropped: the only way to keep it was to edit every imported transaction by hand. **Notes** now sits in the column mapping alongside Description, Vendor and Reference, and whatever you point it at is stored on the transaction. It also earns its own column in the import preview whenever something is mapped into it, so you can see you picked the right column before anything is written, and it can be saved in a template like every other mapping. Over-long values are truncated to what the field accepts rather than being imported into a transaction you could no longer edit ([#340](https://github.com/otherworld-dev/Budget/issues/340))
- **The API can now read a receipt photo into a draft transaction.** `POST /api/v1/ocr/extract` takes a photographed receipt (JPEG, PNG or WebP) and returns a draft for the user to confirm: merchant, date, printed total, line items, and — on the vision-model providers — the currency when one is legible; nothing is recorded until the client saves it through the ordinary create call, so retrying costs nothing but another scan. The reading is done by whichever OCR provider the administrator configured (below); failures carry a stable machine code (`ocr_not_configured`, `ocr_quota_exhausted`, `ocr_extraction_failed`) so a client reacts to what happened rather than parsing prose, and `ocr_available` on the new `GET /capabilities` reports the real state so clients hide the flow instead of hitting the error. A category is suggested by running **your own categorisation rules** against the extracted merchant — computed on your server, so the provider sees the image and nothing else, ever. When the line items don't add up to the printed total the draft says so rather than silently trusting either side. Documented in the [REST API guide](https://budget.otherworld.dev/docs/api.html) and the OpenAPI description ([#533](https://github.com/otherworld-dev/Budget/issues/533))
- **Recording a transaction over the API is now retry-safe, and can carry the receipt with it.** `POST /api/v1/transactions` accepts an optional `idempotency_key`: a client that times out on mobile data cannot know whether its POST committed, so a repeat of the same key within a week answers with the transaction the first attempt recorded instead of inserting a duplicate — the single most damaging failure a capture client can produce, closed server-side. The same call now takes an optional `photo` part, recording the transaction and attaching the receipt in one request, plus a `merchant` field and a `type` that defaults to money-out. A new `GET /transactions/recent` returns the newest activity flat and merchant-first for a capture app's glanceable list. Wire field names across v1 settled on `snake_case` (`account_id`, `parent_id`, `line_items`) before anything ships against it
- **Receipt scanning can now be set up, and it is off until you do.** A new **Receipt scanning** block in *Settings → Admin Settings* chooses which OCR backend reads a photographed receipt: this Nextcloud's own configured AI provider, any OpenAI-compatible endpoint — a vision model on your own network is a first-class option, not a footnote — or Otherworld's hosted relay with a license key. The choice is server-wide and an administrator's to make, because it decides who else sees your receipts. Until one is chosen the app sends receipt images nowhere at all: there is no default backend and no fallback. Your server makes the request rather than your phone or browser, so an API key never leaves the server and a backend that isn't reachable from the internet works perfectly well. Keys are stored encrypted and are never shown again after saving — leave the field blank to keep the stored one. Only the image is ever sent; account names, balances and other transactions are not. The [Receipt Scanning guide](https://budget.otherworld.dev/docs/receipt-scanning.html) sets out exactly what goes where for each option. With the API endpoint above, scanning works for capture clients as soon as a provider is configured; the scan button in the web interface arrives in the next release
- **A documented REST API, so Budget can be reached from outside the web UI.** A versioned, read-and-capture API now lives at `/ocs/v2.php/apps/budget/api/v1` — list your accounts and categories, browse and filter transactions, record a new one, and attach a receipt photo to it. It authenticates with an ordinary **Nextcloud app password** (or a token from Nextcloud's Login flow v2), so there is no separate credential to manage and revoking the entry under *Settings > Security* cuts off whatever was using it. That makes a phone capture app, a shell script or an [n8n](https://n8n.io) workflow a matter of configuration rather than code — the [REST API guide](https://budget.otherworld.dev/docs/api.html) has worked examples, and a machine-readable OpenAPI description ships with the app. Version 1 deliberately stops at reading and appending: editing, deleting and everything else stays in the web UI, which keeps the contract small enough to hold still. Fields will be added to it, never removed or renamed. Every amount crosses the wire as an exact decimal string (`"42.50"`) rather than a JSON number, so a client cannot lose a penny to floating point on the way in or out. Note this is quite separate from the internal endpoints the web UI calls, which follow the database and change without notice
- **The accounts page can now be tailored to what you actually want to see.** A gear button next to the tile/list switcher opens display settings for the page. Tick which attributes appear on each account — account type, institution, (masked) account number, last reconciled date, converted balance, and, on tiles, the 7-day balance trend and the status dot. Drag those same attributes into the column order you want for the list view (`Alt`+`↑`/`Alt`+`↓` does it from the keyboard); name and balance can be moved as well, they just can't be hidden. And choose how accounts are ordered: by name, balance, type, institution, last reconciled or date added, ascending or descending. Tiles follow the same attribute order as the list columns, hiding an attribute drops its column so the rest can spread out, and everything is remembered in your browser alongside the tile/list preference
- **Categories can now be left out of budgeting without being left out of everything else.** A new **Exclude from budgeting** checkbox sits alongside *Exclude from reports* on a category. Where the reports flag removes a category from all spending figures, this one is budget-only: the category keeps counting in reports, the dashboard, insights and every total, and simply drops out of the Budget page, the summary cards, budget alerts, the budget vs. actual report and envelope rollover. Meant for spending you want to see but can't sensibly budget — gifts, medical bills, home repairs — so you stop being told you're over budget on a figure you never set. Excluding a parent excludes its subcategories too, and like the reports flag it stays with the owner on a shared category
- **Select every transaction matching the current filter, not just one page.** Ticking the header checkbox on the Transactions list now offers *"Select all N matching transactions"* when more rows match than fit on the page, so a bulk delete or edit can cover thousands of rows in one go instead of 250 at a time. The selection is dropped if you change the filter, so a mass action can never silently include rows you're no longer looking at, and bulk deletes of many rows are much faster (the account balance is recomputed once per account instead of once per row) ([#336](https://github.com/otherworld-dev/Budget/issues/336))
- **A Help & Docs page, in the app.** The sidebar's *Help & Docs* entry used to throw you straight out to GitHub. It now opens a real page listing every guide with a one-line summary, a shortcut to the keyboard cheat sheet, the Quick Add page URL, and the System Info panel for pasting into a bug report. The floating **?** button still gives you the short version for whatever page you're on, and now links through to the full page

### Changed
- **A saved OFX/QIF template now remembers your field mapping as well as your account routing.** These templates stored the routing only, so a bank that puts the payee in the memo had to have Description and Notes re-pointed on every single import — the choice was silently reset to the format defaults each time. Picking a saved template now restores both. Templates you saved earlier carry no mapping and are unaffected: their routing applies exactly as before and the mapping keeps the defaults ([#340](https://github.com/otherworld-dev/Budget/issues/340))
- **A reference longer than 100 characters is now refused when you type it, instead of failing when it is saved.** The field was validated against a 255-character limit while the database column holds 100, so anything in between passed every check and then broke on the way to disk — a clean "too long" message is a better outcome than a server error. Nothing already stored is affected ([#340](https://github.com/otherworld-dev/Budget/issues/340))
- **A rule condition saying an import source is *not* something will start behaving differently on OFX and QIF imports.** Because those imports never recorded a source at all, a negated Import Source condition matched every row from them; now that they do record one, it is evaluated for real. If you have a rule along the lines of *source is not "Bank Sync"*, check it still does what you meant on your next OFX or QIF import ([#338](https://github.com/otherworld-dev/Budget/issues/338))
- **An import rule that sets notes "only if empty" no longer fires on OFX rows that carry a memo.** With the memo now kept in the transaction's notes (above), the field is genuinely no longer empty on those rows, so an *if empty* rule correctly leaves it alone; an *append* rule adds to the memo rather than replacing it. Rules set to always overwrite are unaffected ([#338](https://github.com/otherworld-dev/Budget/issues/338))
- **The bill, transfer, savings goal, debt scenario, pension, asset and contact dialogs now use the same layout.** Each was a narrow single-column form that had to be scrolled; they are now laid out in columns sized to what they actually hold — three for a bill (**Bill**, **Payment**, **Schedule**) and a debt scenario (**Scenario**, **Payments**, **Debts**), two for a transfer, goal, pension and asset, and a compact single column for a contact. Everything in them is visible at once, with Save and Cancel pinned below the fields. A bill's split rows span the full width of the dialog rather than being squeezed into a column, and a pension shows the pot fields or the income fields depending on its type, without leaving a gap where the other one would be
- **The four tag dialogs now match the rest.** Add Tag, Edit Tag, Add Tag Set and Edit Tag Set are two-field dialogs, so they stay compact rather than being stretched into columns — but they pick up the same chrome as the bigger dialogs: a rule under the title, and Save/Cancel on a divided bar at the bottom right instead of loose against the left edge
- **The category dialog gets the same treatment.** Naming fields (name, type, parent, colour) sit under **Details** on the left, the two exclusion options under **Options** on the right, and **Tag Sets** spans the full width below them — no scrolling, and the two checkboxes now read as ordinary checkbox rows instead of a bold heading with a stray box floating above it
- **The transaction dialog gets the same three-column desktop layout as the account dialog.** Adding or editing a transaction was a 500-pixel-wide strip roughly a screen and a half tall, with a line of help text under every field restating its label. It is now laid out as **Transaction** (date, account, type, amount), **Details** (description, vendor, category, split toggle, tags) and **Extras** (receipts, notes, exclude from forecast), all visible at once with nothing to scroll for. Switching on *Split across categories* opens the split table across the full width of the dialog instead of squeezing it into a narrow column
- **The account dialog now fits on one screen.** Adding or editing an account meant scrolling through roughly two screens of form in a narrow 700-pixel strip — eighteen fields, most of them empty, each with a line of help text underneath repeating what its label already said, and the Save button stranded at the very bottom. The dialog is now laid out for a desktop screen: three columns — **Details**, **Banking**, and **Rates & limits** with **Advanced** beneath it — showing every field at once with nothing to scroll for and nothing hidden. A column block with nothing to offer your account type, such as rates and limits on a Cash account, doesn't appear at all; Save and Cancel are pinned below the fields; the help text that merely restated its label is gone; and the current balance is shown as the calculated figure it is rather than a text box you can't type into. The columns reflow to two and then to a single stack on narrow windows and phones
- **The documentation has a home of its own: [budget.otherworld.dev/docs](https://budget.otherworld.dev/docs/).** Every link that used to send you to raw Markdown files on GitHub — the in-app help panel and Help & Docs page, the README, the install guide and the app store listing — now opens the rendered site, which is searchable and readable on a phone
- **The Settings page is tidier.** The *Save Changes* / *Reset All to Defaults* buttons were stranded in the middle of the page, with the Quick Add Page and System Info sections stuck below them, and Danger Zone was not the last thing on the page. Sections now run in a sensible order, with Admin Settings and Danger Zone at the end and the buttons at the very bottom. Quick Add Page and System Info have moved to the new *Help & Docs* page, since neither was a setting
- The action buttons on an account row in the list view no longer sit flush against the last column

### Fixed
- **The backup now actually contains your data — all of it.** The export/import zip under *Settings → Migration* carried only categories, accounts, transactions, bills, import rules and settings; everything else silently vanished when moving servers. Reported for tags ([#351](https://github.com/otherworld-dev/Budget/issues/351)), but the full list of what a migration used to lose is sobering: tags and their assignments, tag sets, **transaction splits**, recurring income, savings goals, assets and their value history, pensions with contributions and snapshots, per-account interest-rate history, manual exchange rates, import templates and remembered account links, saved reports, net-worth and budget history, reconciliation history, debt payoff scenarios, muted categories, shared-expense contacts with their shares and settlements — and on transactions, the links joining transfer pairs (so every transfer fell apart into an income and an expense), bill references, the split flag, and reconciliation/pension links. All of it now exports, and imports with every cross-reference remapped to the new server's ids. Old backups still import exactly as before; new backups are format 1.2.0. Deliberately still excluded, and now stated in the archive's manifest: bank-sync connections (provider agreements are instance-specific and must be re-established), shares with other users (they reference people on the old server), receipt files (stored in Nextcloud Files, not in the app), and the fetched exchange-rate cache (your manually set rates are included)
- **Marking a recurring transfer paid no longer loses the deposit half of its pre-booked transactions.** When a transfer had its next occurrence pre-booked as a scheduled pair, marking it paid cleared the withdrawal leg but *deleted* the deposit leg — the source account paid out and the destination account never received the money, quietly understating it by one payment each cycle. Both legs of the pair are now cleared together. Payments already recorded this way are missing their deposit; the *Convert to transfer* action on the surviving withdrawal recreates the other half
- **Transfers no longer count as income and spending in the analysis reports.** The dashboard's income and expense totals have left transfers between your own accounts out since 2.28.0, but the Reports page never got the same treatment: a £500 transfer appeared as £500 of income in **Income Analysis** (grouped by month, source or category) *and* £500 of spending in **Expense Analysis** (by month, vendor, account or tag) — and in the new **Income & Expenses** report only the incoming half was counted, overstating the net by the full amount moved. Every report view now excludes linked transfers, matching the dashboard, so shuffling money between your accounts changes no report figure. Two things are unchanged by design: a report filtered to a single account still shows that account's own transfer legs, because the money genuinely entered or left it; and only transfers the app knows to be transfers are excluded — ones created with the Transfer type, recurring transfers, and rows joined with *Match transfer*. Two unlinked rows entered by hand still count as ordinary income and spending ([#349](https://github.com/otherworld-dev/Budget/issues/349))
- **"Use Default Categories" failed with "A category with this name already exists" whenever any default was still present.** The button seeds the whole catalogue in one go and gave up on the first name it found already taken — creating nothing at all. Easy to hit without doing anything odd: the category list shows one side at a time, so emptying the Expense view put the button on screen while the Income tree still existed in full, and pressing it failed on *Income* before a single expense category was created. Seeding now fills in exactly what is missing — an existing category is kept as it is, its missing subcategories are added underneath it, and everything else is created around it — so the button always finishes what it can instead of refusing the lot. A double-click while the first request was still running could also race itself into duplicates; the button now ignores the second click ([#348](https://github.com/otherworld-dev/Budget/issues/348))
- **Amounts in Kazakhstani tenge were shown with the code rather than the symbol.** KZT was selectable and priced correctly, but it was missing from the front-end's symbol table, so every figure came out as `KZT1,234.56` where the rest of the app would have written `₸1,234.56`
- **Envelope budgets ignored everything you spent in a category's subcategories, so the whole budget rolled over untouched.** The carryover looked for spending filed against the budgeted category itself and nowhere else. Budget €300 on *Groceries* and file the receipts under *Groceries › Supermarket* — the ordinary way of using subcategories — and it found nothing to subtract: July carried the full €300, August carried €600, September €900, growing by the untouched budget every month. The same screen said so in two contradictory ways, because the Groceries row itself has always added its children up: "spent €250 of €300" sat directly beside "+€300 carried". An envelope now covers the whole branch — the category and everything filed underneath it — so the amount carried forward is the leftover you'd work out by hand. A subcategory with its own envelope still keeps its own chain and is left out of its parent's rather than counted twice. Subcategories stay out of a parent's envelope when you've excluded them from budgeting or from reports, when they budget on a different period (a quarterly amount can't be added to a monthly envelope), or when they're income categories — and so does anything filed underneath those. Budget alerts and the budget-vs-actual report read the same corrected figure. Nothing was stored wrong: the carryover is recalculated from your budgets and transactions every time it's shown, so the numbers correct themselves as soon as you update ([#341](https://github.com/otherworld-dev/Budget/issues/341))
- **Envelope budgets also ignored anything you spent in a shared account, with the same result.** The two queries the carryover uses to total up spending were scoped to the accounts you *own*, while every other budget figure on the page is scoped to the accounts you can *see*. So a category you fund out of an account shared with you looked untouched to the envelope: the full budget rolled forward each month, next to a row that correctly showed the money as spent. Budget alerts had the same split — they now measure spending over the same accounts as the budget they compare it against, including their split transactions ([#341](https://github.com/otherworld-dev/Budget/issues/341))
- **A long CSV column could import a transaction you were then unable to edit.** Text taken from a CSV was stored exactly as the file wrote it, with no regard for what the field can hold. A notes column over 2,000 characters — easy to hit with a bank that packs a whole payment reference into one cell — imported perfectly happily and then failed validation the moment you opened that transaction, so no change to it could be saved until you shortened the note by hand. Over-long Vendor and Reference values were worse on MySQL and PostgreSQL: the row was rejected outright and counted as an error rather than imported. Imported text is now truncated to the field's limit, exactly as OFX and QIF imports already were, and leading or trailing whitespace is stripped rather than stored ([#340](https://github.com/otherworld-dev/Budget/issues/340))
- **"Check the server log for details" pointed at a log with nothing in it.** When rows failed to import the warning told you to look in the server log, but the import never wrote there — the only record was in the browser's developer console, which is not where anybody was being sent. Failed rows, unresolvable accounts and balance recalculation failures are now logged properly with the row number and the underlying error ([#340](https://github.com/otherworld-dev/Budget/issues/340))
- **The column mapping step never highlighted the columns you had mapped.** Each mapped column was supposed to be marked in the preview table underneath; the highlight was looked up by column position while the mapping holds column *names*, so it silently matched nothing and no column was ever highlighted for any ordinary CSV ([#340](https://github.com/otherworld-dev/Budget/issues/340))
- **A transaction added "today" could be filed as a future payment and left out of the account balance.** Whether a date counts as future was decided using the *server's* calendar, but the date comes from *yours* — the web form pre-fills your device's date, and a capture app sends the phone's. Whenever your local date ran ahead of the server's, everything you recorded was quietly marked **scheduled**, and scheduled transactions are deliberately excluded from the balance: you added a purchase and the balance did not move. On a UTC-hosted Nextcloud that is the hour after midnight for anyone in British Summer Time, and most of the working day for anyone in Australia or New Zealand. The date is now judged in **your own timezone** (the one Nextcloud already knows from your session), falling back to the instance's configured timezone, so today is today wherever you are — while genuinely future-dated payments are still scheduled and still stay out of the balance until their date arrives. Transactions already misfiled this way corrected themselves within a few hours through the existing scheduled-transaction job; nothing was lost
- **QIF import has never worked: it reported rows in the preview and then imported none of them.** A QIF file's accounts are matched to yours by an identifier the QIF parser never actually produced, so every account in the file was skipped — the import finished reporting success, with zero transactions added and no error to explain it. Underneath that, the parser had no notion of where it was in the file: an `!Account` header block was read as though it were a transaction (importing a row dated with the account's *description*), and because a real Quicken export opens with its category list, that whole list was read as an extra account containing one bogus transaction per category. Accounts are now identified by their name in the file, `!Account` blocks set the account's name, type and description as they should, and the sections that never held transactions — the category list, classes, memorised payees, security prices — are skipped instead of being imported as data. A file that does not name its accounts shows them as *Account 1*, *Account 2* in file order. Dates are also read properly now: Quicken pads them to a fixed width (`12/ 4'98`), which nothing recognised, and a date that cannot exist — a 13th month — was passed to the database as text rather than being rejected ([#338](https://github.com/otherworld-dev/Budget/issues/338))
- **Import rules could not match on "Import Source" for OFX, QIF or any non-CSV import.** Only CSV imports recorded where a transaction came from, so a rule condition on **Import Source** was silently false for every OFX and QIF row — and, because an unknown field inverts under a NOT, a rule saying *source is not …* fired on all of them instead. OFX and QIF imports now record `OFX Import` and `QIF Import`, joining the existing `CSV Import`, `Bank Sync` and `Toshl`, and the values are listed in the [rules guide](https://budget.otherworld.dev/docs/rules.html). Note the source describes how a transaction arrived and is not stored on it, so this criterion still matches nothing when a rule is re-run over existing transactions — the guide now says so ([#338](https://github.com/otherworld-dev/Budget/issues/338))
- **The column mapping did nothing at all on OFX and QIF imports, and the memo was thrown away.** Every field in the mapping step could be changed and none of them had any effect — the import silently ignored the mapping and always took the description from the OFX *name* field. Banks that put the real payee in the *memo* instead (a common Canadian pattern) had no way to import a usable description, and the memo itself was parsed, shown in the preview, and then discarded rather than saved anywhere. Worse, a statement whose entries carry only a memo and no name imported with a completely blank description. Now: **Description**, **Notes**, **Vendor** and **Reference** can each be pointed at any field the file actually contains, the memo is kept in the transaction's notes by default, and a missing name falls back to the memo instead of importing nothing. Date, amount and type come from the file's structure and are no longer offered as mappable, along with the income/expense, account and currency columns that these formats never had — those dropdowns are gone rather than left on screen doing nothing ([#338](https://github.com/otherworld-dev/Budget/issues/338))
- **The import preview showed every amount as a plain positive number, whichever way the row was going.** The preview is sent each amount unsigned with the direction alongside it, and it drew the number while ignoring the direction — so a statement of nothing but expenses previewed as a column of figures indistinguishable from income, and the step whose whole purpose is to be checked before anything is written could not show the one thing most worth checking. Amounts in the preview are now signed and coloured: an expense reads `-€91.29` in red, income `€500.00` in green, and the column is right-aligned so the figures line up. What was imported was correct all along — only the preview was silent about it ([#339](https://github.com/otherworld-dev/Budget/issues/339))
- **A negative amount written any way other than a leading hyphen imported as income.** Only `-1234.56` was understood; every other notation had its sign thrown away with the currency symbols. That covers a trailing minus (`1.234,56-`, as written by a number of German and mainframe exports), brackets (`(1,234.56)`, the accounting convention several US and UK banks follow), and a typographic minus or dash in place of an ASCII hyphen. A trailing minus was the worst of the three: left on the end of the number it also pushed the decimal separator out of place, so `91,29-` imported as income of 9,129.00 — a hundred times the real figure, on the wrong side of the ledger. All three now import as expenses, and a lone `-` in an amount column still means "nothing here" rather than a negative. If you have already imported a file with trailing minuses, re-importing it will add the corrected rows rather than recognising them as duplicates, because the rows that went in were keyed on the wrong amount ([#339](https://github.com/otherworld-dev/Budget/issues/339))
- **Dialogs on the Assets, Pensions, Savings Goals, Debt Payoff, Tags and Import pages opened behind the sidebar.** Fourteen dialogs — including Add Asset, Add Pension, New Scenario and Add Savings Goal — were written inside the page content area, which Nextcloud paints as its own layer. A dialog can never rise above the sidebar from in there, however high its own stacking order is set, so it appeared cut off behind the app navigation. They now sit alongside the dialogs that always worked, and cover the whole window like the rest
- **The remove button on a split row sat under the Description box instead of beside it.** The row's Description input was written without its closing bracket, so the browser swallowed the tag that should have ended the field and folded the remove button into it — the row's fourth column stayed empty and the ✕ dropped onto its own line. It now sits at the end of the row where it belongs
- **A mapped Type column is no longer ignored, so unsigned exports stop importing as all income.** Mapping a **Type** column (`Expense`/`Income`, `Debit`/`Credit`, `DR`/`CR`, `Withdrawal`/`Deposit`, …) had no effect: the direction was always taken from the sign of the amount. Files that write every amount as a positive number and state the direction in a separate column — Nextcloud Tables exports, and a number of banks and budgeting apps — therefore imported every single row as income, quietly moving the balance the wrong way by twice the amount. The mapped column now decides the direction; rows where it is blank or unrecognized still fall back to the sign ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **The import preview now warns before a batch goes in the wrong direction.** Two new warnings appear above the preview summary: one when a mapped Type column is blank or unrecognized on some rows (naming how many), and one when nearly every row would be booked as income into an account whose history is nearly all expenses, or the reverse. Neither blocks the import ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **Every transaction showing "Unknown Account" after restoring a backup.** Restoring a backup gives every account a new id, but a page that was already open kept the old ones, so nothing in the ledger could be matched to an account and the whole Account column read *Unknown Account* — with nothing in the browser console to explain it. The same happened in any second tab left open during a restore. The transaction list now notices that it is holding a stale account list and refreshes it by itself, and a restore finishes reloading its data before reporting success ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **A failed accounts request no longer blanks the Category column too.** If the accounts request failed while the app was loading, the rest of the load was abandoned as well, so both the Account and Category columns fell back to *Unknown Account* and *Uncategorized* behind a generic "Failed to load data" message. The two lists now load independently, and the message names which one failed and says to reload the page when an expired session is the cause ([#333](https://github.com/otherworld-dev/Budget/issues/333))
- **Select all now counts during reconciliation.** In a reconciliation session, the header select-all checkbox ticked the row checkboxes visually but the Ticked total and Difference didn't move, and the ticks never reached the server — so they were also silently lost when leaving and resuming the session. Select all now registers every row it ticks (or unticks) with the session exactly like a manual tick, and no longer wipes ticks made on other pages of the list ([#337](https://github.com/otherworld-dev/Budget/issues/337))
- **Deleting an account that still has transactions now offers to delete them too, instead of failing with an unhelpful message.** The delete failed with *"Failed to delete account: Failed to delete account"* — the real reason (the account still has transactions) was being replaced by a generic message on its way to the browser. The prompt now says how many transactions the account has and offers to remove them along with it, which makes a bad import easy to undo; decline and nothing is deleted. Transfers pointing at the deleted transactions are unlinked, leaving the counterpart in the other account intact ([#336](https://github.com/otherworld-dev/Budget/issues/336))

## [2.40.0] - 2026-07-26

### Added
- **Keyboard shortcuts.** Budget can now be driven from the keyboard. Press **?** anywhere for a cheat sheet. Globally, `/` (or `Ctrl`/`Cmd`+`K`) focuses search and `g` then a letter jumps to any page in the sidebar (`g d` Dashboard, `g t` Transactions, and so on — every page has a letter). Any dialog now closes with `Esc`, traps `Tab` inside itself, focuses its first field on open, and saves with `Enter`. On the Transactions list, `j`/`k` move a row cursor, `e` (or `Enter`) edits the highlighted row, and `x` selects it. Shortcuts stay out of the way while you're typing in a field
- **Export and import your import rules as a file.** New **Export** and **Import** buttons on the Rules page: Export downloads every rule you own as a single JSON file (a lightweight backup, or a way to move your rule set to another instance without a full data export); Import reads such a file back in and creates the rules. A rule referencing a category or account that doesn't exist on the target instance is rejected and reported rather than mis-filed. Rules shared with you are left out of the export, and rules remain part of the full data export too ([#318](https://github.com/otherworld-dev/Budget/issues/318))
- **Import rules can now be shared.** Rules join the list of things you can share with another Nextcloud user (alongside accounts, categories, bills, income and goals) — pick which rules to share, read-only or read/write, from a share's *Configure* panel. Shared rules show a *Shared* badge on the Rules page, can be run and (with write) edited by the recipient, and run during their imports too; only the owner can delete one. A shared rule's *set category*/*set account* action only takes effect for the recipient when that category/account is also shared with them, so a transaction is never filed under something they can't see ([#320](https://github.com/otherworld-dev/Budget/issues/320))
- **Import rules can now match on the account.** A new **Account** condition scopes a rule to a specific bank account (with NOT for "any account except this one"), and a companion **Account Type** condition matches by kind of account (checking, savings, credit card, …). Both work when importing into an account and when running rules over existing transactions ([#322](https://github.com/otherworld-dev/Budget/issues/322))
- **Tag sets now work on shared categories.** Opening a category shared with you shows its tag sets; with write access you can add, edit and delete tag sets and tags on it just like your own categories, and read-only shares show them without edit controls. Previously any tag-set action on a shared category failed ([#328](https://github.com/otherworld-dev/Budget/issues/328))
- **Bulk edit can now clear a transaction's category.** The *Bulk Edit Transactions* dialog's Category dropdown gained an **Uncategorized** option alongside *Don't change*, so you can un-categorize many transactions at once ([#332](https://github.com/otherworld-dev/Budget/issues/332))
- **Deleting a category that still has transactions now offers to reassign them.** Instead of blocking with *"reassign or delete them first"*, the delete prompt offers to move the category's transactions — and any in its subcategories — to **Uncategorized** and remove it in one step ([#332](https://github.com/otherworld-dev/Budget/issues/332))

### Fixed
- **The browser Back button now moves between pages inside Budget.** Switching pages (Dashboard, Transactions, Accounts, …) records a history entry and updates the address bar, so Back and Forward step through the pages you visited in the app instead of jumping straight out to whatever you were looking at before you opened Budget. The current page also survives a refresh, and links that deep-link into a page (e.g. from search) still work.
- **Bills with "Auto-pay when due" turned off could still auto-pay themselves.** The auto-pay flag (and the other bill toggles) could be read as *on* when it arrived as text rather than a true/false value — the classic `(bool)"false"` trap — so a bill created or restored with auto-pay off could still be auto-paid. All bill toggles are now parsed strictly as booleans on create, edit and import ([#335](https://github.com/otherworld-dev/Budget/issues/335))
- **Cryptocurrency accounts and their transactions now keep full precision.** Amounts were capped at 2 decimal places on entry and storage, so e.g. `0.00012345 BTC` was rounded to `0.00`. Account balances, transactions and splits now accept and store up to 8 decimals, following each currency's native precision (BTC 8dp, XRP 6dp, JOD 3dp, and so on); fiat currencies are unchanged and still 2dp. Amounts on bills, recurring income and savings goals denominated in crypto are not yet covered ([#331](https://github.com/otherworld-dev/Budget/issues/331))
- **Shared categories keep the owner's order, and editors can reorder them.** Recipients saw shared categories in an arbitrary order and couldn't move them; they now appear in the owner's order, and a write-share recipient can drag to reorder (the new order applies for the owner and everyone it's shared with). Reordering no longer silently fails when sort positions collide — the whole sibling group is renumbered on each move ([#328](https://github.com/otherworld-dev/Budget/issues/328))
- **Shared categories now open for the recipient instead of doing nothing.** A read-only shared category couldn't be selected in the list at all, and even when reached its detail/recent-transactions/spending endpoints returned `404` (they looked the category up under the viewer, so one owned by someone else was never found). Clicking a shared category now opens a read-only view showing the owner's transactions and analytics for it ([#328](https://github.com/otherworld-dev/Budget/issues/328))
- **Recording a bill's payment failed when the bill used a shared account.** A bill can point at an account owned by another user — a partner's shared account — but marking it paid, and the one-click **Record transaction** repair, threw *"Failed to record payment"* (a `DoesNotExistException` in the log) because the transaction was booked against the person clicking rather than the account's owner. Bill payments are now recorded against the account owner, so a share recipient can mark shared bills paid; a bill whose account was since deleted now shows an actionable message instead of the generic failure ([#334](https://github.com/otherworld-dev/Budget/issues/334))
- **A one-time bill marked paid without a recorded transaction could not be reached to fix it.** After a one-time bill is marked paid it deactivates and drops off the Bills list, yet it still appears in the *Payments without a recorded transaction* card telling you to assign an account first — with no way to open it. That prompt is now an **Assign an account** button that opens the bill for editing ([#333](https://github.com/otherworld-dev/Budget/issues/333))

## [2.39.1] - 2026-07-11

### Fixed
- **Share recipients saw wrong dashboard totals.** For a user whose accounts are all shared from someone else, the Income/Expenses This Month cards counted transactions in the owner's **"Exclude from reports" categories** — the exclusion list was built only from the viewer's own categories, so the owner's internal-transfer legs inflated the recipient's income and expenses while the owner's own dashboard was correct. Shared categories now keep their owner's exclusion for every viewer, and per-viewer **"Hide from my reports"** mutes are honored by these totals as well ([#326](https://github.com/otherworld-dev/Budget/issues/326))

## [2.39.0] - 2026-07-11

### Added
- **The Bills page now flags payments without a recorded transaction.** A warning card lists bills that were marked paid in the last 60 days without a transaction being created or linked — the situation where the app balance silently detaches from the bank. Each entry has a one-click **Record transaction** repair that books the missing payment (dated the day it was marked paid, both legs for transfers, splits applied). Deliberate skips via the *Skip* button are not flagged ([#274](https://github.com/otherworld-dev/Budget/issues/274))
- **QAR (Qatari Riyal)** and **JOD (Jordanian Dinar)** are now available as account currencies. JOD amounts use the currency's native 3 decimal places. Automatic exchange rates cover both. Requested in [#321](https://github.com/otherworld-dev/Budget/issues/321)

### Fixed
- Editing a **monthly recurring income** never saved the changes — the app showed *"Income saved successfully"* but the Expected Day (and every other field) kept its old value. Any update whose payload contained an empty field (a monthly income always sends its yearly-only "expected month" as empty) reloaded the entity mid-save and threw away the edits. Thanks to @redsteadz for the fix ([#324](https://github.com/otherworld-dev/Budget/issues/324), [#325](https://github.com/otherworld-dev/Budget/pull/325))
- The **"Exclude from forecast"** checkbox on a transaction appeared unticked whenever the edit dialog was reopened, and saving the transaction again then really did reset the flag. The flag was stored correctly (including when set by an import rule) but the transaction list never sent it back to the browser, so the dialog always showed — and re-saved — it as off ([#326](https://github.com/otherworld-dev/Budget/issues/326))
- **Income/Expenses This Month** (and the other report summary totals) deducted transactions in **"Exclude from reports" categories** without converting them to the base currency, so on multi-currency setups the deduction was applied at the wrong rate — and for a single selected account the deduction wrongly included every other account's excluded transactions too ([#326](https://github.com/otherworld-dev/Budget/issues/326))
- **Imports no longer bring in flagged duplicates by default.** The preview's **"Show duplicates"** checkbox — on by default — secretly doubled as the skip-duplicates switch, so every import ran with duplicate-skipping off and rows flagged *Duplicate* were imported anyway. It is now purely a display filter; a new explicit **"Import flagged duplicates too"** option (off by default, resets each import) covers the deliberate re-import case. The preview's per-row checkboxes, which were never actually read by the import, are gone, and the *New Transactions* count no longer includes flagged duplicates ([#327](https://github.com/otherworld-dev/Budget/issues/327))
- **Marking a bill paid no longer suggests unrelated transactions as "existing" matches.** The *Existing Transaction Found* dialog offered any unlinked same-day debit as a candidate — cigarettes could be presented as a "match" for a mortgage — steering people into marking bills paid without recording the payment, the classic source of app-vs-bank balance drift. Candidates now must match the bill by amount or name, a weak match is never pre-selected (the safe default is creating the transaction), and the *"Don't create any transaction"* option now states — and warns after — that the account balance will not reflect the payment ([#274](https://github.com/otherworld-dev/Budget/issues/274))
- **Overdue bills no longer double-book when marked paid.** The scheduled placeholder pre-created for the next occurrence was written as an ordinary *cleared* transaction whenever the advanced due date was not in the future, so it counted toward the balance immediately — alongside the actual payment. Next-occurrence placeholders are now always scheduled, regardless of date
- **Restoring a backup preserves every bill setting.** The data import dropped most bill fields: custom recurrence patterns (restored bills then advanced one day at a time instead of quarterly/etc.), transfer destination and description pattern, auto-pay, reminder days, tags, split templates, start/end dates, remaining payments, forecast exclusion and the future-transaction opt-out

### Changed
- The **Match transfer** dialog now also lists candidates from accounts in a **different currency** (any amount, within the date window), so cross-currency transfer pairs — e.g. imported from CSV — can finally be linked by hand. Automatic matching after imports is unchanged and still only links exact same-currency amounts ([#326](https://github.com/otherworld-dev/Budget/issues/326))

## [2.38.0] - 2026-07-07

### Fixed
- The **account selector** saved in the gear settings of insight tiles (Monthly Comparison, Large Transactions, Weekly Spending, Year-over-Year) was silently ignored — the tiles always showed all-accounts data. The saved account now actually scopes the tile's numbers
- Importing transactions that trigger the **Auto-Link as Transfer** rule action no longer shows *"Cannot use object of type Transaction as array"* on the import screen. The import itself always completed — the error came from the transfer-linking step afterwards, which also means those transfers were never actually linked ([#314](https://github.com/otherworld-dev/Budget/issues/314))
- The **Recent Transactions** dashboard tile now honors its **"Rows to show"** setting above 8 — the display respected the setting but the data fetch was hardcoded to 8 rows, so values of 9–20 silently showed only 8

### Added
- **Edit auto-categorization rules as JSON.** The rule editor gains a **Builder / JSON** toggle. The JSON view shows the raw rule structure — editable and paste-friendly — checked when you save, and switching back to Builder repopulates the visual widgets. A **Copy JSON** button makes it easy to move a rule between instances (category/account IDs are instance-specific, as noted in the view). Requested in [#318](https://github.com/otherworld-dev/Budget/issues/318)

- **Hide shared categories from your own reports.** Categories shared with you gain a per-viewer **"Hide from my reports"** toggle on the Categories page. Unlike the owner's "Exclude from reports" flag — which stays owner-only because it changes every viewer's reports at once — this only affects your own reports and dashboards; the owner and other viewers see no difference. Applied at the SQL layer through the same choke points as the owner flag, so every report and insight tile honors it consistently

- **"Exclude shared accounts" on the remaining dashboard tiles.** The per-tile toggle added in v2.37 now also covers **Budget Progress, Monthly Comparison, Large Transactions, Weekly Spending, Category Trends, Cash Flow Forecast and Year-over-Year** (shown in the gear menu when you have shared accounts). Bills, income and pension tiles are deliberately not included — they show entity data, not account aggregates

- **Clickable spending charts.** Clicking a slice (or bar) on the **Spending by Category** dashboard tile or the Reports page pie chart jumps to the transaction list filtered to that category, scoped to the chart's date range and account. Tiles set to "top-level only" include the subcategories in the filter so the listed transactions match the clicked amount ([#317](https://github.com/otherworld-dev/Budget/issues/317))

- **Per-bill opt-out of pre-created transactions.** The **"Create future transaction for this bill"** checkbox is now a persistent bill setting instead of a one-shot option at creation. Bills with it unticked never get a scheduled placeholder — not at creation, not after marking paid, not after skipping — and toggling it on an existing bill adds or removes the pending placeholder immediately. Previously the checkbox only affected the moment a bill was created, while every payment re-enabled pre-booking unconditionally, so unticking it never actually opted a bill out ([#311](https://github.com/otherworld-dev/Budget/issues/311))

- **Convert a transaction into a transfer.** The **Match transfer** dialog gains a **"No match? Create the other side"** section: pick one of your accounts and the app creates the opposite transaction there and links the pair as a transfer. Until now the dialog could only link two *existing* transactions, which left no way to correctly book payments to accounts that have nothing to import — e.g. a loan tracked as its own account ([#313](https://github.com/otherworld-dev/Budget/issues/313))

### Changed
- Scheduled (future-dated) transactions now show a **Scheduled** badge in the main transaction list, with a tooltip explaining they are not counted until they occur. Previously only the account detail view had the badge and the main list showed scheduled rows in italics alone, which made a bill's pre-created next occurrence easy to mistake for a duplicate booking ([#311](https://github.com/otherworld-dev/Budget/issues/311))
- The transaction list **Total** no longer includes scheduled transactions — they are placeholders for money that has not moved yet ([#311](https://github.com/otherworld-dev/Budget/issues/311))

## [2.37.0] - 2026-06-28

### Added
- **Exclude shared accounts from reports.** When other people have shared accounts with you, the **Reports** page gains an **"Exclude shared accounts"** toggle so you can see just your own accounts' figures. The same option is available per-tile (in the gear menu) on the account-based dashboard cards — **Income vs Expenses**, **Spending by Category**, **Top Spending Categories** and **Recent Transactions**. It's off by default (shared accounts are included, as before) and only appears when you actually have shared accounts. Note: a transfer between one of your accounts and a shared account can only be partly seen when shared accounts are excluded, so income/expense totals may be slightly overstated in that case.

### Fixed
- Saving share settings failed with **"Some entities do not belong to you"** (HTTP 400) when the **"Auto-share new"** toggle was enabled for a type, or after using **Select All** — the auto-share toggle (which shares the same `data-type` as the entity checkboxes) was being collected as a phantom entity and sent as a null id. Entity selection is now scoped precisely, so share settings save correctly with auto-share on ([#306](https://github.com/otherworld-dev/Budget/issues/306))

### Changed
- The **Categories** page now also lists categories that have been shared with you, shown read-only with a **"Shared · &lt;owner&gt;"** badge. Previously it showed only your own categories, so anyone using a budget made up entirely of shared categories saw an empty page even though the categories worked everywhere else ([#306](https://github.com/otherworld-dev/Budget/issues/306))
- Categories shared with you at **Edit** permission are now **editable** — rename them and change their colour straight from the Categories page (they carry a **"Shared (editable) · &lt;owner&gt;"** badge). Read-only shares stay read-only, and a category's type, parent, budget, report visibility and deletion all remain owner-only ([#306](https://github.com/otherworld-dev/Budget/issues/306))

## [2.36.0] - 2026-06-27

### Added
- **Auto-share new entities.** Each person you share with now has an **"Auto-share new"** toggle per entity type (accounts, categories, bills, recurring income, savings goals) in their sharing settings. Turn it on and anything you create from then on is shared with them automatically, at the permission you choose — no more sharing each new bill or category by hand ([#306](https://github.com/otherworld-dev/Budget/issues/306))

### Fixed
- Code-integrity **"Some files have not passed the integrity check"** errors reporting `FILE_MISSING` for `js/.htaccess` and `vendor/tecnickcom/tcpdf/tools/.htaccess`. The app no longer ships any `.htaccess` files — the Nextcloud App Store strips them from the published archive, which left the signature expecting files that were no longer present. Neither file was needed (the JS one only set a redundant cache header) ([#307](https://github.com/otherworld-dev/Budget/issues/307))
- Deprecation warning in the Nextcloud log — the notifier now throws `UnknownNotificationException` instead of `InvalidArgumentException` for unrecognised notifications, as required by Nextcloud 30+ ([#308](https://github.com/otherworld-dev/Budget/issues/308))
- Reports and the dashboard summary were empty when a single account flagged **"Exclude from reports"** was the only account selected. Accounts flagged out of reports are now only dropped from the **all-accounts** views; explicitly selecting one shows its data as normal ([#309](https://github.com/otherworld-dev/Budget/issues/309))

## [2.35.1] - 2026-06-25

### Fixed
- Categories marked **"Exclude from reports"** are now consistently excluded everywhere, including the **Income vs Expenses** trend, **Category Trends**, **Top Spending Categories** and the monthly spending chart — not just the dashboard summary. Exclusion is now applied in the database query itself, so reports and dashboard insight tiles can no longer disagree about which categories count ([#219](https://github.com/otherworld-dev/Budget/issues/219))

## [2.35.0] - 2026-06-25

### Added
- **Pensions revamp.** You can now record a contribution as a transfer **from a bank account** — the matching withdrawal is created automatically and kept out of your spending — and record **withdrawals/drawdown** back into an account ([#304](https://github.com/otherworld-dev/Budget/issues/304)). **Scheduled (recurring) contributions** (monthly/quarterly/yearly) can post automatically or on demand ([#251](https://github.com/otherworld-dev/Budget/issues/251)). DC pensions gained a configurable **projection target** with a progress indicator and a **"today's money"** (inflation-adjusted) view on the growth chart, plus an optional **Pension Projection** dashboard card. Bank legs that fund a pension show a **Pension** badge in the transaction list.

### Fixed
- Background-job "class does not exist" log spam that could appear after updating PHP/Nextcloud/the app: the app's autoloader is no longer "authoritative", so it falls back to PSR-4 and self-heals if PHP's cached class map is stale after an update ([#305](https://github.com/otherworld-dev/Budget/issues/305))
- Newly-added dashboard widgets now load their data immediately instead of staying empty until the page is refreshed.
- The pension detail panel's **balance history** and **activity** are no longer broken — those views called endpoints that didn't exist; they now show a proper balance chart and a merged timeline of contributions, withdrawals and balance updates, each removable ([#251](https://github.com/otherworld-dev/Budget/issues/251))
- Editing a split transaction with three or more parts no longer zeroes or overwrites the other splits. The last split row is now a read-only "remaining" amount (transaction total minus the other parts), and the dialog blocks saving until the parts add up ([#303](https://github.com/otherworld-dev/Budget/issues/303))
- Spending-anomaly notifications no longer crash with "The arguments array must contain 1 items, 0 given" — a stray `%` in the notification text made Nextcloud's translation layer fail, spamming the log every time notifications were rendered ([#305](https://github.com/otherworld-dev/Budget/issues/305))

## [2.34.0] - 2026-06-24

### Added
- The transaction list filters now include a **Reconciled** filter (All / Reconciled / Not reconciled), so you can quickly see which transactions still need reconciling ([#301](https://github.com/otherworld-dev/Budget/discussions/301))
- A **Budget alert threshold** setting controls when a category appears on the Budget Alerts tile (default 80% of budget). Set it to 100% to be alerted only when a category actually goes over budget, rather than when it's merely approaching or fully used ([#293](https://github.com/otherworld-dev/Budget/issues/293))

### Fixed
- Creating a category (or account) no longer fails with "Unknown column 'excluded_from_reports'" on instances where an earlier upgrade was interrupted or restored from a mid-upgrade backup. A self-healing migration re-adds the affected columns automatically on update ([#302](https://github.com/otherworld-dev/Budget/issues/302))

## [2.33.1] - 2026-06-18

### Fixed
- On some installs an earlier update was recorded as applied but didn't fully run (an interrupted upgrade, or a database restored from a backup taken mid-upgrade), leaving the `excluded_from_forecast` column missing — so every new transaction failed with "Unknown column 'excluded_from_forecast'". A migration now re-adds the column automatically on update. (Also surfaced by the new database-error `detail` field added in 2.32.0.) ([#289](https://github.com/otherworld-dev/Budget/issues/289))

## [2.33.0] - 2026-06-18

### Added
- **Run reports on multiple accounts at once**: the report Account filter is now a checklist — pick any set of accounts (e.g. all your credit cards, or all your checking accounts) or "All Accounts". Applies across the summary, spending, income, cash-flow, category-by-month and year-over-year reports and their CSV/PDF exports ([#299](https://github.com/otherworld-dev/Budget/issues/299))
- **Saved reports**: save a report's settings (type, period, selected accounts, tags and options) under a name and re-run it later from the "Saved Reports" picker in the Reports view. The period is stored as the chosen preset (e.g. "Last 3 months") so a saved report always shows up-to-date data ([#299](https://github.com/otherworld-dev/Budget/issues/299))
- Dashboard tiles that can be scoped to a specific account (Spending by Category, Income vs Expenses, Net Worth History, Recent Transactions, and the other account-aware widgets) now show a small label in their header naming the account they're analyzing — the account you picked in the tile's settings, or "All accounts" ([#296](https://github.com/otherworld-dev/Budget/issues/296))

### Fixed
- The Reports period selector didn't drive the report on reopen: the dropdown kept your last choice (e.g. "Last Year") but the report always reverted to "Last 3 Months", and clicking "Generate Report" used the reverted range instead of the shown period — you had to switch the dropdown away and back. The report now always matches the period shown in the selector (custom ranges are preserved) ([#300](https://github.com/otherworld-dev/Budget/issues/300))
- The Quick Add Transaction dashboard widget couldn't be used on mobile — the lower fields and the "Add Transaction" button were clipped off the bottom of the tile, so a transaction could never be submitted. Its form is now condensed (each label sits beside its field with tighter spacing) so the whole form fits the tile, and it falls back to scrolling within the tile if it's resized very small ([#298](https://github.com/otherworld-dev/Budget/issues/298))
- Editing a split transaction's amount (e.g. inline in the transaction list) left its splits at the old amounts, so they no longer summed to the transaction total. The splits are now rescaled proportionally to the new amount (the last split absorbs any rounding remainder)
- In the edit-transaction dialog, changing one split amount now adjusts another split so the parts keep summing to the transaction total, instead of silently drifting out of balance
- Split transactions weren't counted toward category budgets or spending. When a single transaction was split across categories (e.g. one $1,000 payment split into rent, parking and a deposit), each of those categories showed $0 spent. Split allocations now count toward category spending everywhere it's shown — the Budget view, the Spending by Category chart, and reports ([#297](https://github.com/otherworld-dev/Budget/issues/297))
- Large amounts (e.g. values over 100,000) on the dashboard hero tiles (Net Worth, Income/Expenses This Month, Net Savings, Cash Flow) wrapped onto a second line, splitting the number mid-digits. The amount now stays on one line and its font scales down to fit narrow tiles instead of wrapping ([#295](https://github.com/otherworld-dev/Budget/issues/295))
- The "Asset Value History" dashboard tile (and "Net Worth History") showed its empty-state message anchored near the bottom of the tile instead of vertically centered. When there's no data the message now fills and centers within the chart area ([#294](https://github.com/otherworld-dev/Budget/issues/294))

## [2.32.0] - 2026-06-17

### Added
- **Category by Month report**: a new report (Reports → Category by Month) showing income and expenses per category broken down by month, with a column per month and an overall total. Categories are listed alphabetically with sub-categories grouped under their parents, and **parent rows include the totals of their sub-categories**; a toggle switches to sorting by total instead. Defaults to year-to-date, follows the report date-range and account filters, and exports to CSV and PDF ([#288](https://github.com/otherworld-dev/Budget/discussions/288))

### Changed
- API errors caused by the database now include the underlying driver message (e.g. a missing column) in a separate `detail` field of the error response, visible in the browser's network tab. The user-facing message is unchanged; this makes problems diagnosable on managed Nextcloud instances where admins can't read the server log. The executed SQL and any bound values are stripped from the detail ([#289](https://github.com/otherworld-dev/Budget/issues/289))

### Fixed
- The dashboard "Budget Alerts" tile showed a red "exceeded" alert (with "0% over") for a category whose spending exactly equalled its budget. Spending that fully uses the budget without going over is now treated as a "100% used" warning, not an over-budget alert; only spending that actually exceeds the budget shows as exceeded ([#293](https://github.com/otherworld-dev/Budget/issues/293))
- PDF reports rendered non-Latin characters (Polish, Cyrillic, etc.) in account/category names as "?". The PDF exports used a built-in font limited to Western European characters; they now use an embedded Unicode font (DejaVu Sans), so names display correctly. Applies to the budget report, bills-calendar and year-over-year PDFs ([#292](https://github.com/otherworld-dev/Budget/issues/292))
- Marking a recurring transfer as paid showed a success message but created no account entries. The Transfers screen was only updating the transfer's "last paid" date instead of calling the mark-paid action, so no transactions were recorded; it now creates the paired transfer transactions like the Bills screen does ([#291](https://github.com/otherworld-dev/Budget/issues/291))

## [2.31.0] - 2026-06-14

### Added
- **Exclude an account from totals**: a per-account "Exclude from reports, dashboard & forecast" option (in the account's edit dialog) keeps the account fully tracked but leaves its transactions and balance out of every "all accounts" aggregation — reports, the dashboard, forecast, net worth, total balance and category budgets. The account still appears in your accounts list (with an "Excluded" badge) and on its own detail page, and selecting it explicitly in a report still works ([#286](https://github.com/otherworld-dev/Budget/issues/286))

### Fixed
- The account detail page's overview tiles only counted the transactions on the visible page (e.g. "50" for an account with 1,603). "Total Transactions", "This Month Income", "This Month Expenses" and "Avg. Transaction" are now aggregated server-side over the whole account, so they're correct regardless of paging ([#285](https://github.com/otherworld-dev/Budget/issues/285))
- The dashboard spending chart's "Total Spending" figure (and each category's percentage) only summed the top 10 categories shown in the chart. It now reflects spending across all categories
- The CSV import preview's "Auto-categorized" count was estimated from a 50-row sample and could be wrong for larger imports; it's now counted over the full file on the server
- Editing an existing bill failed with "Failed to update bill" — saving the edit dialog (whether or not anything changed) returned a 400 error. The bill's start-date column, added with the limited-term bills feature, was missing from the list of updatable columns, so the always-sent start date was rejected before the save could run. Bills now save correctly, with a test guarding every persisted column ([#284](https://github.com/otherworld-dev/Budget/issues/284))
- Opening an account's detail page returned a 500 error (the reconciliation-history request failed). The reconciliation controller was missing a trait it relied on, so it couldn't be constructed and every reconciliation endpoint failed; the account page surfaced it via the history sidebar. Now fixed and covered by tests ([#283](https://github.com/otherworld-dev/Budget/issues/283))
- Starting an account reconciliation failed with a confusing "The string did not match the expected pattern" message (most visibly on Safari). The root cause was the reconciliation controller failing to construct (the [#283](https://github.com/otherworld-dev/Budget/issues/283) fix above resolves it); on top of that, the reconciliation screens now read error responses defensively, so any failure shows a clear message with the HTTP status instead of an opaque JSON-parsing error ([#287](https://github.com/otherworld-dev/Budget/issues/287))
- The Budget Overview dashboard widget (and the digest, spending-anomaly and bill-reminder notifications) always showed amounts in US dollars regardless of your configured currency. The server-side amount formatter was reading the wrong settings key and falling back to USD; it now uses your default currency
- The Budget Overview dashboard widget's "Total balance" now converts multi-currency accounts to your base currency instead of summing different currencies under one symbol (currencies without an exchange rate are excluded from the total and named)

## [2.30.2] - 2026-06-13

### Fixed
- Dropdowns in the transaction list (the column-configuration gear menu and the in-cell category/tag/account editors) were cut off when the table had only a few rows, because the table area was shorter than the dropdowns. The transaction table now fills the available height, so every dropdown has room to open in full ([#280](https://github.com/otherworld-dev/Budget/issues/280))
- The Tags column couldn't be shown/hidden — the Show/Hide Columns menu was missing a Tags entry, and the column wasn't wired into the visibility logic. Tags can now be toggled like the other columns ([#281](https://github.com/otherworld-dev/Budget/issues/281))

## [2.30.1] - 2026-06-13

### Fixed
- Adding a detected recurring bill (the **Detect Bills** results, and the new suggestions card) failed with a 500 error. `createFromDetected` passed misaligned positional arguments into bill creation — a value landed in the wrong parameter slot and threw a `TypeError` for every frequency. The call now uses named arguments so it can't drift, and numeric fields are coerced defensively ([#278](https://github.com/otherworld-dev/Budget/issues/278))
- Cancelling bulk actions in the transaction list left the table misaligned (header columns shifted relative to rows) until a page reload. The checkbox column header was being hidden while the regenerated rows kept theirs; the column is now consistently always present and cancelling unchecks rows in place instead of reloading ([#279](https://github.com/otherworld-dev/Budget/issues/279))

## [2.30.0] - 2026-06-13

### Added
- **Envelope (rollover) budgets**: per-category toggle on the Budget view — unspent budget carries into the next month's available amount, and overspend carries as a deficit. The carried amount is always derived from your actual budgets and spending (editing a past transaction recomputes every later month automatically), shown as "300 + 45 carried = 345" on the budget row and included consistently in alerts, the dashboard and reports. Monthly expense categories; carryover starts the month you enable it
- **Statement reconciliation sessions**: reconciling an account is now a real statement workflow — enter the statement's ending balance and date, tick transactions off as you match them, and watch the difference fall to zero live (anchored on your previous reconciliation, not the account's current balance). Sessions persist (leave and resume later), completed reconciliations build a per-account history, and editing or deleting a reconciled transaction warns first and leaves an audit trail
- **Proactive recurring-bill suggestions**: the Bills view now surfaces payments that look recurring but aren't tracked yet (confidence-scored, ignoring transactions already linked to bills and patterns matching existing bills) — create the bill in one click or dismiss it permanently
- **Weekly/monthly digest**: opt-in summary of income vs spending, budget status, upcoming bills, goal progress, unusual spending and new bill suggestions — as a Nextcloud notification, optionally also as a themed email. Period-aware scheduling never double-sends and self-heals after cron downtime
- **Unusual spending alerts**: a notification when a category runs well above its 6-month typical level (median-based, pro-rated for the day of month, minimum-amount floor, max one alert per category per month; threshold tunable in Settings)
- **Scheduled monthly PDF reports**: the previous month's summary report delivered automatically — saved into `Budget/Reports/<year>/` in your Files and/or emailed as an attachment, each channel independently toggleable; a notification links to the file when it lands

## [2.29.0] - 2026-06-12

### Added
- **Nextcloud dashboard widgets**: "Upcoming bills" (next five bills due within 60 days, with overdue/due-today wording) and "Overview" (total balance, this month's budget progress, and an attention line for over-budget categories) — enable them via Customize on the Nextcloud dashboard
- **Unified search**: transactions (description, vendor, notes — own and shared accounts) now appear in Nextcloud's global search bar; clicking a result opens the Transactions view with the search pre-filled
- **Bills calendar feed**: subscribe to your bills from Nextcloud Calendar, phones, or Thunderbird via a token-authenticated ICS feed (Bills > Calendar feed). Occurrences are materialized 12 months ahead — including custom recurrence patterns, semi-monthly schedules, end dates and remaining-payment limits — and bill reminders become calendar alarms. The token can be regenerated at any time; failed token guesses are rate-limited and brute-force protected
- **Receipt attachments**: attach receipts/invoices (JPEG, PNG, WebP, HEIC, PDF — up to 25 MB) to transactions from the edit dialog — upload into `Budget/Receipts/<year>/` or pick an existing file from your Files. Files stay in your own Files space (quota, backups, ownership); the app stores only a reference and never deletes files. Transactions with receipts show a paperclip badge; image attachments get thumbnails; renames/moves in Files are followed automatically and deleted files are shown as missing instead of breaking
- Deep links into the app (`#/transactions`, `#/bills`, …) are now honored on page load, including a pre-filled transaction search (`#/transactions?search=…`)

### Fixed
- **Bill auto-detect patterns now actually work** ([#274](https://github.com/otherworld-dev/Budget/issues/274)): the bill form has always offered a "pattern to match in transaction descriptions", but no import path ever ran the matcher. Imports and bank syncs now mark a bill as paid when a transaction matches its pattern (amount within 10%, account agreement, dated within the bill's due window) — the transaction is linked, never duplicated, the due date advances, and the Bills Calendar ticks the month off. Same-period duplicates and historical re-imports cannot double-advance a bill; the import summary reports how many bills were marked paid
- Transaction search is now case-insensitive on PostgreSQL and SQLite (plain `LIKE` is case-sensitive there — searching "rent" missed "Rent"; MySQL/MariaDB installs were unaffected)
- Bank sync connections no longer get permanently stuck after a failed sync: one transient provider failure (bridge outage, lapsed SimpleFIN subscription, network error) set the connection to an error state that every later sync — manual and the daily background job — refused to touch ("Connection is not active"), with no path back. Failed connections are now retried, so they self-heal once the provider recovers, and the real provider error is surfaced instead of the status gate ([#277](https://github.com/otherworld-dev/Budget/issues/277))

## [2.28.3] - 2026-06-12

### Security
- The recurring-income update endpoint no longer passes the raw request body through to the entity layer — a crafted payload could previously set internal fields such as the owning user (mass assignment, integrity only — no data disclosure). Update keys are now allowlisted like the other endpoints

### Fixed
- Auto-derived recurring budgets (#269) are now consistent across **all** surfaces: the dashboard "Budget Remaining" hero, Budget Progress/Breakdown widgets, Budget Health score, and **budget alerts** now apply the same recurring fallback as the Budget view — a category funded only by recurring bills can now trigger alerts and is counted in headline totals
- Auto-derived budgets now respect bill start/end dates: a bill that hasn't started (or has ended) no longer counts toward today's budget, avoiding double-counting during a planned cost change ([#268](https://github.com/otherworld-dev/Budget/issues/268))
- Recurring income summaries (Income view header, dashboard Income Tracking widget): semi-monthly income was counted at half its value, and a one-time income at full value every month until received
- Transfers page monthly total: semi-monthly and semi-annual transfers were converted incorrectly
- Live forecast cache: cache invalidation never matched the stored key (changes such as toggling "exclude from forecast" appeared to do nothing for up to 5 minutes), and the cache key ignored shared-account visibility, letting a share-restricted viewer briefly see the owner's totals
- Editing a bill's amount without updating its split template is now rejected when the stored splits no longer match (the payment would have silently imported unsplit and uncategorized); setting a split template via the API now clears the bill-level category, matching creation
- Multi-account import partial failures (e.g. a deleted destination account) are now reported in the UI instead of masquerading as a full success
- Import preview now also flags repeated bank transaction IDs for accounts that will be created by the import
- Long OFX FITID hashing threshold raised so every previously-imported FITID keeps its exact ID (re-import dedup continuity)
- Auto-derived category budgets ([#269](https://github.com/otherworld-dev/Budget/issues/269)) now handle every supported frequency correctly: semi-annual bills were over-counted 6×, semi-monthly halved, custom-schedule bills counted every month, and one-time bills inflated the budget monthly until marked paid (now excluded). Frequency math is delegated to the shared calculator, which also gained the missing semi-monthly conversion
- Auto-derived budgets no longer apply to past months — they reflect today's recurring bills/income and were rewriting history (including overriding explicitly-zeroed snapshot budgets)
- Multi-account import: an invalid destination account mid-import no longer aborts the batch, and deferred balance recomputes now always run for already-imported rows
- Bank sync: the post-import balance recompute now keys on transaction creation, not the import counter, so a row persisted just before a non-fatal error still gets its balance update
- The scheduled-transactions background job now recomputes balances from the ledger (it was the last remaining hand-computed balance delta, and could race concurrent imports)
- Import preview now flags a repeated bank transaction ID (OFX FITID) within one file as the duplicate it is, matching what import actually does; per-account preview counts include rows that will import with skip-duplicates off
- Marking a bill paid by linking an existing transaction now warns if the link silently failed (no money movement recorded)
- Extremely long OFX FITIDs are hashed to stay within the import-ID column

## [2.28.2] - 2026-06-11

### Fixed
- Dashboard could render half-empty (hero tiles only, widget grid invisible): a Chart.js resize on a hidden tile's detached canvas threw during initialization, and the widget grid was never revealed. Chart resizing now skips detached canvases and the grid is revealed before the resize pass. Likely also behind "nothing happens" reports after certain actions ([#273](https://github.com/otherworld-dev/Budget/issues/273))
- Dashboard tiles with a saved account selection pointing at a deleted account (e.g. after factory reset + import re-numbered accounts) no longer error with 404s and stay empty — stale selections fall back to all accounts
- **Account balances are now derived from the ledger instead of running deltas** — the root cause behind every historical balance-discrepancy report (#3, #89, #124, #163, #187, #194, #274). The stored balance was a running total that each transaction code path adjusted by hand; any missed or mis-signed delta corrupted it permanently. Every transaction create/update/delete (and retroactive rule run, repair action, import and bank sync) now recomputes `balance = opening balance + net of non-scheduled transactions`, making drift impossible and self-healing past inconsistencies on the next write. A one-time migration backfills the opening balance so **displayed balances do not change on upgrade** ([#274](https://github.com/otherworld-dev/Budget/issues/274))
- Marking a bill as paid now warns loudly when **no transaction was recorded** (bill without an account, or transaction creation failed) — previously the bill was advanced silently and the account balance never reflected the payment, drifting from the real bank balance every cycle ([#89](https://github.com/otherworld-dev/Budget/issues/89), [#274](https://github.com/otherworld-dev/Budget/issues/274))
- The app's own export→import now preserves transaction **status** (scheduled transactions no longer silently become balance-affecting after a migration) and restores the opening-balance invariant for imported accounts
- "Skip Duplicate Transactions" off is now honored: previously rows whose import ID already existed were still rejected deeper in the stack (duplicate-ID guard + unique index), so parts of the batch silently failed to import. Intentional duplicates now get a uniquified import ID and the entire batch imports ([#275](https://github.com/otherworld-dev/Budget/issues/275))
- Import duplicate detection no longer gives false positives for legitimately identical rows — e.g. two same-priced purchases on the same day with the same description. Identical rows within one file now import as distinct transactions (occurrence-aware import IDs), while re-importing the same statement still skips everything it already imported. Re-importing an older statement also recovers transactions the previous logic wrongly skipped ([#276](https://github.com/otherworld-dev/Budget/issues/276))

## [2.28.1] - 2026-06-07

### Fixed
- Install/upgrade aborted on **Nextcloud 32 and earlier** with *"Primary index name on `oc_budget_import_templates` is too long"*. The `budget_import_templates` migration created its primary key without an explicit name, so Nextcloud derived a default name and hit the Oracle-compatibility identifier limit (the unprefixed table name is exactly 23 characters). The primary key now has an explicit short name. Thanks to @TheUnderdev for the report and fix ([#272](https://github.com/otherworld-dev/Budget/pull/272))

## [2.28.0] - 2026-06-07

### Added
- **Shared savings goals** — share a savings goal with another Nextcloud user. Recipients see a "Shared" badge and can view progress; with write permission they can edit the goal and add money, while only the owner can delete it ([#255](https://github.com/otherworld-dev/Budget/issues/255))
- **Auto-derived budgets from recurring items** — a (sub-)category with no manually-set budget now shows its committed recurring total (active recurring bills + recurring income, normalized to the budget period) as an automatic budget limit, marked "auto". Typing a value always overrides it ([#269](https://github.com/otherworld-dev/Budget/issues/269))
- **Exclude extraordinary/one-time items from the forecast** — a per-transaction "exclude from forecast" flag (with a "No forecast" list badge), the same flag on recurring bills/income (propagated to generated transactions), and a matching import-rule action. Flagged amounts still affect your balance but are kept out of the projection averages ([#270](https://github.com/otherworld-dev/Budget/issues/270))
- **Reusable CSV import templates** — save column mappings and import options and reapply them to future imports ([#247](https://github.com/otherworld-dev/Budget/issues/247))
- **OFX/QIF import account routing** — route multi-account OFX/QIF files to the right Budget accounts, remembered across subsequent imports
- **Bank sync: pending transactions** — option to import not-yet-posted (pending) transactions, automatically reconciled when they clear ([#257](https://github.com/otherworld-dev/Budget/issues/257))
- **Bill start dates** — a bill only occurs on or after its start date, making it easy to change a recurring cost mid-year by ending one bill and starting another ([#268](https://github.com/otherworld-dev/Budget/issues/268))
- **"Shared with me" expenses view** — recipients can now see expenses that have been shared with them ([#248](https://github.com/otherworld-dev/Budget/issues/248))
- **Dashboard period indicator** — chart tiles now show a read-only indicator of the period they cover ([#250](https://github.com/otherworld-dev/Budget/issues/250))

### Fixed
- Dashboard now collapses to a single full-width column on phones, independent of your configured desktop column count ([#249](https://github.com/otherworld-dev/Budget/issues/249))
- "Excluded from reports" categories no longer appear in the Budget view ([#266](https://github.com/otherworld-dev/Budget/issues/266), [#267](https://github.com/otherworld-dev/Budget/issues/267))
- Category spending chart shows income as positive with the correct label ([#265](https://github.com/otherworld-dev/Budget/issues/265))
- Tag-linked savings goals now sum net realized contributions (credits minus debits, excluding scheduled) ([#264](https://github.com/otherworld-dev/Budget/issues/264))
- Recurring income description is now persisted on create ([#263](https://github.com/otherworld-dev/Budget/issues/263))
- Transfers are now excluded from dashboard income/expense totals ([#262](https://github.com/otherworld-dev/Budget/issues/262))
- Account Breakdown report now uses each account's own currency instead of a single assumed one ([#256](https://github.com/otherworld-dev/Budget/issues/256))
- Fixed a PageController crash (TypeError) on unauthenticated requests ([#259](https://github.com/otherworld-dev/Budget/issues/259))
- Quick Add date field normalization on iOS ([#235](https://github.com/otherworld-dev/Budget/issues/235))

### Docs
- Documented the standalone Quick Add page and the iOS home-screen workaround
- Noted that GoCardless no longer accepts new bank-sync sign-ups; EU/UK self-hosters without an existing account are pointed to manual import ([#271](https://github.com/otherworld-dev/Budget/issues/271))

## [2.27.8] - 2026-06-02

### Added
- **Cross-currency transfer support** — Transfers between accounts with different currencies now show a destination amount field, auto-filled from exchange rate data and user-editable. New `/api/exchange-rates/convert` endpoint for rate lookups ([#254](https://github.com/otherworld-dev/Budget/issues/254))

### Fixed
- Factory reset fails on PostgreSQL — DELETE with JOIN not supported, replaced with select-then-delete pattern ([#253](https://github.com/otherworld-dev/Budget/issues/253))
- CSV import `str_getcsv` deprecation warning on PHP 8.4 — added explicit escape parameter ([#252](https://github.com/otherworld-dev/Budget/issues/252))
- Deleting a linked transfer now unlinks the counterpart first, preventing dangling references that break the dashboard ([#254](https://github.com/otherworld-dev/Budget/issues/254))
- Pension detail panel crash — missing DOM elements for type/provider/value fields
- Pension detail panel not showing — `display:none` not being overridden
- Compiled German translations from Weblate

## [2.27.7] - 2026-05-31

### Fixed
- Shared account users can now delete, update, and split transactions on shared accounts ([#245](https://github.com/otherworld-dev/Budget/issues/245))
- Categorized transfers involving credit cards now correctly handled in hero tile totals — liability transfers are no longer skipped by the excluded-category deduction ([#243](https://github.com/otherworld-dev/Budget/issues/243))
- Quick Add page: improved link contrast, consistent date field sizing on iOS, added web app meta tags ([#235](https://github.com/otherworld-dev/Budget/issues/235))

## [2.27.6] - 2026-05-30

### Fixed
- Hero tiles double-subtracting categorized transfers — transfers with an "exclude from reports" category had their amount deducted twice ([#243](https://github.com/otherworld-dev/Budget/issues/243))
- "Mark bill as paid" crashes with TypeError when matching transactions are found — missing settings parameter in currency formatter ([#222](https://github.com/otherworld-dev/Budget/issues/222))
- Quick Add standalone page not scrollable on mobile — Nextcloud's `#content` overflow:clip now overridden ([#235](https://github.com/otherworld-dev/Budget/issues/235))

## [2.27.5] - 2026-05-30

### Fixed
- Migration crash on update: `renameTable()` does not exist in Nextcloud's SchemaWrapper. Replaced with create + copy + drop pattern ([#242](https://github.com/otherworld-dev/Budget/issues/242))

## [2.27.4] - 2026-05-30

### Added
- **Semi-Monthly frequency** — Twice-per-month option (e.g., 1st and 16th) for bills, income, and transfers. Distinct from bi-weekly (every 14 days) ([Discussion #239](https://github.com/otherworld-dev/Budget/discussions/239))
- **Quick Add standalone page** — Minimal transaction entry page at `/apps/budget/quick-add` for mobile use. Discoverable via Settings (copyable URL) and dashboard tile link ([#235](https://github.com/otherworld-dev/Budget/issues/235))

### Fixed
- Fatal error when applying import rules with account filter — wrong `IQueryBuilder` namespace ([#240](https://github.com/otherworld-dev/Budget/issues/240))
- Month labels showing wrong month on the 30th/31st of the month (DateTime overflow from Feb/Apr/Jun etc.)
- Database migration error on MariaDB — `budget_dismissed_imports` table name too long with `oc_` prefix ([#241](https://github.com/otherworld-dev/Budget/issues/241))
- CI workflow now validates migration table/index name lengths automatically

## [2.27.3] - 2026-05-29

### Fixed
- **Shared accounts now included across all features** — Reports (spending, income, cashflow, tags), forecasts, net worth, and category transaction counts now include data from shared accounts ([#215](https://github.com/otherworld-dev/Budget/issues/215))
- Quick-add page dropdowns now show shared accounts and categories
- 18 TransactionMapper query methods updated to support shared account filtering via `visibleAccountIds`

## [2.27.2] - 2026-05-29

### Added
- **Dismissed Imports** — Deleted bank sync transactions are remembered and won't be re-imported on the next sync ([#230](https://github.com/otherworld-dev/Budget/issues/230))
- **Force Re-sync** — New "Force" button on bank sync connections to re-import previously dismissed transactions ([#230](https://github.com/otherworld-dev/Budget/issues/230))
- Changing or clearing an account mapping automatically clears the dismissed list so re-sync works cleanly

### Fixed
- Categories marked "Exclude from reports" now actually excluded from spending and income reports — filter was checking wrong key ([#219](https://github.com/otherworld-dev/Budget/issues/219))
- System Info diagnostics no longer shows expected 403 errors for non-admin users ([#236](https://github.com/otherworld-dev/Budget/issues/236))

### Changed
- Updated documentation for v2.27 features (rules, settings, dashboard, sharing, bank sync)
- Removed outdated password protection documentation

## [2.27.1] - 2026-05-29

### Fixed
- Dashboard summary now includes shared accounts in balance totals, currency breakdown, and account count ([#215](https://github.com/otherworld-dev/Budget/issues/215))
- SimpleFIN sync now passes `start-date` parameter — fixes credit card accounts returning zero transactions ([#230](https://github.com/otherworld-dev/Budget/issues/230))
- System Info panel no longer fails with DbalException due to wrong column names in sharing query ([#236](https://github.com/otherworld-dev/Budget/issues/236))
- Recompiled all l10n files — Russian translation now fully available, Polish language added ([#237](https://github.com/otherworld-dev/Budget/issues/237))

## [2.27.0] - 2026-05-29

### Added
- **Transaction Type Rule Criteria** — Rules can now filter by Income or Expense transaction type ([#229](https://github.com/otherworld-dev/Budget/issues/229))
- **Auto-Link as Transfer Action** — New rule action that automatically finds a matching opposite transaction and links them as a transfer. Works in manual rule application, CSV import, and bank sync ([#229](https://github.com/otherworld-dev/Budget/issues/229))
- **System Info Diagnostics** — Settings panel showing data stats, server info, and recent logs for troubleshooting ([#228](https://github.com/otherworld-dev/Budget/issues/228))
- **Inline Split Transactions** — View and edit transaction splits directly in the transaction modal
- **GitHub Actions CI** — Automated linting and test pipeline on push
- **149 New Tests** — Comprehensive unit tests for previously untested services and controllers
- Compiled translations for Polish, Russian, and German

### Fixed
- Dashboard rendering polish and cross-browser consistency
- Bank sync diagnostic logging and SimpleFIN pending transaction date fix (posted=0 → correct date)
- Undefined `transferCatCount` variable in repair findings
- JS lint errors and warnings cleaned up across entire codebase

### Changed
- Replaced 830-line manual dependency injection with Nextcloud autowiring
- Extended `AbstractCrudService` in 3 more services (Goals, Pensions, Assets)
- Removed password protection backend entirely (non-functional legacy feature)
- Improved security: user scoping on `findByAccount`, input validation, deduplicated router switches

## [2.26.3] - 2026-05-27

### Changed
- Removed non-functional password protection UI and related auth module
- Removed unused `RequiresAuthTrait` and custom API wrapper (`api.js`)
- Cleaned up security and code quality issues from codebase review

## [2.26.2] - 2026-05-27

### Fixed
- Transfer counterpart transaction now inherits the selected category instead of being set to Uncategorized (#220)
- Categories marked "Exclude from reports" now properly excluded from spending and income reports (#219)
- Dashboard tile settings (account, date range) now persist and load correctly on page reload (#218)
- Duplicate tile instances now restored from saved config on reload (#218)
- One-time bills no longer incorrectly shown as "paid" after changing frequency from recurring (#222)
- Rule group names now included in save request (was silently dropped)

### Added
- Compiled translations for French, Czech, and Russian (#221, #223)

## [2.26.1] - 2026-05-25

### Fixed
- Shared R/W users can now edit and delete shared accounts (#216)
- Dashboard summary now includes shared accounts in totals (#215)
- Hero tiles no longer truncate large values — text wraps instead (#214)
- IBAN, routing number, and sort code fields now shown for all checking/savings accounts regardless of currency (#217)
- Navigation search field no longer autofilled by Chrome (#213)
- Help & Docs link now opens in a new tab instead of showing a blank page (#212)
- Rule group names now saved correctly when creating/editing rules

## [2.26.0] - 2026-05-23

### Added
- **Gridstack.js Dashboard** — Replaced custom drag-and-drop with Gridstack.js for reliable tile positioning, drag, and reflow.
- **Hero Tile Reordering** — Hero tiles can now be reordered via drag-and-drop when the dashboard is unlocked.
- **Duplicate Dashboard Tiles** — Add multiple instances of chart and transaction tiles (up to 5 each), each with independent account/period settings. Available for: Income vs Expenses, Spending by Category, Net Worth History, Asset Value History, and Recent Transactions.
- **Category Details Chart** — Date range picker (3m / 6m / 12m / 2y) and account filter on the category spending chart. Budget vs actuals line overlay when a budget is set.
- **Account Filtering** — Added account selector to Budget Progress and Top Spending Categories dashboard tiles. Backend support for account filtering on budget report and category details APIs.
- **Dashboard Tile Sizing** — All chart and list tiles now properly flex-fill their Gridstack cells, with responsive overflow and scroll behavior.

### Fixed
- Dashboard tiles not dropping where expected — resolved by switching from CSS Grid auto-placement to Gridstack.js absolute positioning.
- Chart tiles rendering as flat lines or empty — fixed canvas sizing within flex containers and deferred chart rendering until after layout.
- Shared account transactions failing to load (#207).
- Top-level category toggle now functional on all applicable tiles (#208).

## [2.25.0] - 2026-05-21

### Added
- **Debt Payoff Charts** — Stacked area chart showing each debt declining over time, with toggle to individual line view. Hover tooltips show per-debt balances.
- **Debt Scenarios** — Create, save, and compare named payoff scenarios with different strategies (avalanche/snowball), extra monthly payments, one-time lump sums, debt selection, and interest rate overrides.
- **Scenario Comparison** — Side-by-side comparison of avalanche vs snowball strategies showing months to payoff, total interest, and a recommendation.
- **Debt Progress Dashboard Widget** — Countdown to debt-free date, progress bar showing percentage paid off, next payoff milestone, and ahead/behind schedule status.
- **Debt Chart Dashboard Widget** — Mini sparkline chart showing debt decline trajectory on the dashboard.
- **Days Until Debt Free Hero Widget** — Hero tile showing countdown to projected debt-free date.

### Fixed
- **Running Balance Across Pages** ([#194](https://github.com/otherworld-dev/Budget/issues/194)) — Rewrote running balance to compute server-side across all account transactions, eliminating page boundary calculation errors.
- **Rules Not Applying Tags** ([#204](https://github.com/otherworld-dev/Budget/issues/204)) — Fixed deferred tag actions being silently dropped during rule execution.
- **Dashboard Lock/Unlock Icons** — Replaced non-rendering CSS icon classes with inline SVGs for lock/unlock and settings gear buttons.
- **Category Dropdown Clipped** — Fixed category autocomplete dropdown being cut off at the bottom of the transactions table.
- **Accounts Tile Settings Icon** — Settings gear icon now visible on dark themes (uses currentColor).

### Removed
- **Dead Category Settings Button** — Removed non-functional gear button from the categories page header.

## [2.24.0] - 2026-05-20

### Added
- **Import Rules for Bank Sync** — Bank sync transactions now run through import rules when the "Apply rules" toggle is enabled per connection. Rules with "Apply during import" will auto-categorize, tag, set vendors, etc.
- **Import Source Rule Criteria** — New "Import Source" field in rule criteria. Match on "Bank Sync", "CSV Import", or "Toshl" to target specific import sources.
- **Savings Goal Color & Account** ([#203](https://github.com/otherworld-dev/budget/issues/203)) — Color picker and account selector on savings goals now save correctly. Progress bars on the dashboard use the saved color.

### Fixed
- **Account Tab Date Format** ([#200](https://github.com/otherworld-dev/budget/issues/200)) — Date column now uses the user's configured format instead of ISO.
- **Account Tab Vendor Column** ([#200](https://github.com/otherworld-dev/budget/issues/200)) — Vendor is now a separate column instead of being merged into Description.
- **CSV Import TypeError** ([#201](https://github.com/otherworld-dev/budget/issues/201)) — Fixed crash when Account column contains numeric values.
- **Account Detail Page Jump** ([#194](https://github.com/otherworld-dev/budget/issues/194)) — Pagination buttons no longer skip multiple pages due to stacked event listeners.
- **Rules Table Borders** — Fixed misaligned row borders caused by `display:flex` on the status column.
- **Rules Action Badges** — V2 rule actions (category, vendor, tags, type, etc.) now display correctly in the rules list.
- **Remove Group Button** — The ✕ button to remove a criteria group in the rule editor now works (was missing data-path attribute).
- **Transaction Table Column Widths** — Set explicit column widths on account transaction table for proper alignment.

## [2.23.0] - 2026-05-20

### Added
- **Auto-Create Transactions for Recurring Income** — Same as bills' auto-pay. When enabled, the background job creates scheduled transactions automatically when the expected date arrives. Includes Nextcloud notifications on success/failure.
- **Category Column in CSV Import** ([#193](https://github.com/otherworld-dev/budget/issues/193)) — Map a CSV column to "Category" for auto-creation during import, same as the Toshl preset.
- **Budget Month Navigation Arrows** — Left/right arrows flanking the month selector for quick month switching.
- **Account List View Click Navigation** — Clicking an account row in list view now opens the account details page.
- **Balance Colour in Account List View** — Account balances in list view now show green for positive, red for negative.

### Fixed
- **Bill Description Not Saved** ([#196](https://github.com/otherworld-dev/budget/issues/196)) — Bill descriptions now properly saved on create and update, and carried to auto-generated transactions.
- **Budget Month Off-By-One** ([#199](https://github.com/otherworld-dev/budget/issues/199)) — Fixed UTC timezone conversion causing wrong month selection in certain timezones.
- **Liability Opening Balance Edit** ([#195](https://github.com/otherworld-dev/budget/issues/195)) — Editing a liability account no longer auto-negates positive balances, allowing credit/overpayment values.
- **Running Balance with Scheduled Transactions** — Scheduled transactions are now excluded from running balance calculation in both account detail and main transaction views.
- **Scheduled Transaction Styling** — Future/scheduled transactions now show with reduced opacity in the main transactions table, matching the account detail view.
- **Transaction Table Column Alignment** — Added column classes to account transaction table headers for proper alignment with data rows.
- **Categories Search Padding** — Fixed search icon overlapping text in the categories search bar.
- **Bill Amount Spacing** — Added proper top padding to bill amount display.

## [2.22.0] - 2026-05-18

### Added
- **Accounts Grid/List Toggle** — New toggle in the accounts header to switch between tile grid and compact list view. Preference saved to localStorage.
- **Live Balance Preview** — When editing an account's opening balance, the current balance updates in real-time.
- **Dashboard Tile Settings Modal** — Tile configuration (reorder, show/hide) now opens in a centered modal instead of inline at the bottom of the tile.

### Fixed
- **Dashboard tile reorder** — Reordering accounts in the tile settings now applies immediately without page refresh.
- **Toshl import UX** — Correct preview counts, category creation counting, and loading indicator between steps.
- **Institution autocomplete error** — Fixed TypeError when typing in the institution field on account forms.
- **Asset modal spacing** — Added proper margin between form groups.
- **Account list view** — Balance text no longer overlaps action buttons.
- **CSS isolation** — Added stacking context isolation to prevent external widget bleed-through in the navigation.

## [2.21.1] - 2026-05-17

### Fixed
- **Toshl import: language-independent headers** — Now uses positional column mapping instead of matching header names. Works regardless of Toshl's export language (German, French, etc.).
- **Toshl import: multi-currency conversion** — When a transaction is in a foreign currency (e.g., HUF), the import now uses the "In Main Currency" value (e.g., 85 EUR) instead of the original amount (e.g., 26,000 HUF).
- **Toshl import: category caching with pre-existing data** — Fixed duplicate category creation and tag lookup performance when importing into an account that already has categories from a previous import.
- **Toshl import UX** — Column mapping dropdowns hidden when preset is selected; preview count shows actual total instead of "50 of 50"; category creation toast after import.

## [2.21.0] - 2026-05-17

### Added
- **Find Transfers** — New "Find Transfers" button on the Transfers page that detects recurring transfer patterns from transaction history. Shows source account, lets you pick the destination, and creates them as proper linked transfers.
- **Account Column in CSV Import** — Manual CSV import now supports mapping a column to "Account" and "Currency". Accounts are auto-created with inferred types, same as the Toshl preset.

### Fixed
- **Rules UI Dark Mode** — The criteria builder and action builder in the Rules page now render correctly in dark mode. Replaced all hardcoded light-mode colors with Nextcloud CSS variables.

## [2.20.1] - 2026-05-17

### Fixed
- **MariaDB compatibility**: `CAST(... AS VARCHAR)` is not valid on MariaDB. Changed to `CAST(... AS CHAR(n))` which works on all three databases (MySQL/MariaDB, PostgreSQL, SQLite).

## [2.20.0] - 2026-05-17

### Added
- **Liability Account Model** ([#187](https://github.com/otherworld-dev/budget/issues/187)): Loan, credit card, mortgage, and line of credit accounts now store balances as negative numbers internally. Payments (credits) correctly decrease the balance; charges (debits) increase it. The display layer shows absolute values with "owed" context.
- **Mortgage and Line of Credit** account types added to the account type dropdown.
- **Import from App** — App-specific import presets with Toshl Finance as the first supported app. Select "Toshl Finance" from the import format dropdown and the app handles column mapping, date/amount formats, and auto-creation automatically.
- **Toshl Import: Category Auto-Creation** — Categories from Toshl's Category column are created automatically if they don't exist.
- **Toshl Import: Tag Set Integration** — Toshl tags map to Budget's tag set system (not subcategories). A "Tags" tag set is created per category.
- **Toshl Import: Multi-Account Auto-Creation** — Accounts from Toshl's Account column are created automatically with inferred types (e.g., "Cash" → cash, "Investment" → investment) and currencies from the CSV.
- **Toshl Import: Full Preview** — Preview shows accounts to create, categories to create, tags to create, and transfer rows to skip before executing.

### Fixed
- **PostgreSQL compatibility** ([#185](https://github.com/otherworld-dev/budget/issues/185), [#192](https://github.com/otherworld-dev/budget/issues/192)): Fixed `SUBSTR()` on date columns by casting to VARCHAR. Affects all report/trend queries.
- **CSV encoding detection** ([#189](https://github.com/otherworld-dev/budget/issues/189)): Import now auto-detects ISO-8859-1, Windows-1252, and ISO-8859-15 encodings and converts to UTF-8.
- **Horizontal scrolling** ([#188](https://github.com/otherworld-dev/budget/issues/188)): Transaction table no longer overflows viewport with long descriptions.
- **Scheduled transaction auto-clear**: Editing a scheduled transaction's date to today or past automatically changes status to cleared and updates the account balance.
- **Liability balance display**: Account detail view now shows absolute value for liability accounts instead of raw negative number.
- **Net worth formula**: Corrected for negative liability balance model.
- **Category delete error message**: Now explains why deletion failed and what to do.
- **Database migration**: Existing liability account balances automatically negated on upgrade.
- **Backward-compatible import**: Legacy data exports with positive liability balances are converted during import.

## [2.19.1] - 2026-05-15

### Fixed
- **DI registration mismatches**: Fixed missing `IL10N` in `BankSyncService`, missing `LoggerInterface` in `BillService` and `RecurringIncomeService` DI registrations causing 500 errors on income and bills pages.
- **API credentials exposure**: Institutions endpoint changed from GET to POST so GoCardless secrets are no longer in URL query parameters.
- **Premature active status**: New GoCardless connections and re-authorizations now use `pending_auth` status until bank authorization is completed, preventing failed background sync attempts.
- **False-positive expiration**: Transient API errors during reauth checks no longer incorrectly mark connections as expired; only definitive statuses (EX/RJ/SA) trigger expiration.
- **Double-click protection**: All wizard buttons now have busy guards preventing duplicate submissions.
- **Auth check conflict**: Fixed onclick/addEventListener collision in the authorization check step.
- **Budget account unmapping**: Users can now clear a mapped budget account back to unmapped.
- **Transaction ID collisions**: Fallback hash for transactions without IDs now includes account ID and index to prevent silent deduplication of identical purchases.
- **Provider revocation**: Disconnecting a GoCardless connection now revokes the requisition at the provider.
- **API efficiency**: `refreshAccounts` no longer fetches transaction data unnecessarily, saving GoCardless API quota.
- **Background job memory**: Credentials are no longer bulk-decrypted; connections processed one at a time.
- **Null safety**: Fixed potential TypeError when disconnecting with mappings section not rendered.

### Changed
- Country names in bank selection now use `Intl.DisplayNames` for automatic locale-appropriate translation.
- Connection name validated (1-255 chars), country code validated (2-letter ISO), redirect URLs validated against Nextcloud base URL.
- SimpleFIN claim POST now has a 30-second timeout.
- Default currency fallback changed from GBP to EUR for GoCardless.
- Service-layer messages wrapped in IL10N for translation support.
- Background job converted from service locator to constructor injection.

## [2.19.0] - 2026-05-15

### Added
- **GoCardless Bank Sync Wizard** ([#184](https://github.com/otherworld-dev/budget/issues/184)): Complete multi-step connection flow — enter API credentials, select your country and bank from a searchable grid with logos, then authorize at your bank. Previously the institution selection step was missing, making GoCardless connections non-functional.
- **Re-authorization Flow**: Expired GoCardless connections (90-day PSD2 limit) now show a "Re-authorize" button instead of requiring disconnect/reconnect.
- **Sync All Connections**: New button to sync all active bank connections sequentially with progress feedback and aggregated results.
- **Refresh Accounts**: Button in account mappings to re-fetch the account list from the bank provider.

### Fixed
- **GoCardless sync always failing** ([#184](https://github.com/otherworld-dev/budget/issues/184)): Fixed "Bank authorization has expired" error that occurred on every sync because the connect flow never sent the institution ID, so no bank requisition was created.
- **Exception messages leaking to clients**: Controllers now return generic error messages instead of exposing internal exception details.
- **SQLite compatibility**: Replaced MySQL-specific `CAST(AS CHAR)` with `SUBSTR` for cross-database compatibility.
- **Budget summary double-counting**: Children's spending no longer counted twice in parent category totals.

### Changed
- Controllers now use `request->getParams()` instead of reading `php://input` directly, following Nextcloud framework conventions.
- Replaced debug `error_log()` calls with proper PSR logger usage.

## [2.18.1] - 2026-05-11

### Fixed
- **Duplicate detection false positives** ([#163](https://github.com/otherworld-dev/budget/issues/163)): Payment + next occurrence pairs (same `created_at`, ~30 days apart) were incorrectly flagged as duplicates. Now only flags entries within 14 days of each other.
- **Bill date edit not updating nextDueDate** ([#163](https://github.com/otherworld-dev/budget/issues/163)): Editing a bill on an older version left a stale nextDueDate. Now verifies consistency on every save and recalculates if needed.

## [2.18.0] - 2026-05-11

### Added
- **Description field for bills, income, and transfers** ([#181](https://github.com/otherworld-dev/budget/issues/181)): Optional description that is used when transactions are auto-generated.
- **Semi-annually frequency support**: Bills can now use semi-annual frequency (every 6 months), previously missing from the frequency calculator.

### Fixed
- **FrequencyCalculator rewrite**: Fixed 6 bugs affecting bill date calculations:
  - Daily bills double-advancing (skipping 2 days instead of 1) with forceAdvance
  - Biweekly bills only advancing 1 week instead of 2
  - Quarterly bills getting stuck when dueMonth was >3 months behind
  - Days 29-31 truncated to 28 for quarterly/yearly/one-time bills
  - One-time bills incorrectly advancing +1 year on create
  - forceAdvance using a 2099 date hack that broke custom frequency bills
- **Bills list shows only active bills** ([#163](https://github.com/otherworld-dev/budget/issues/163)): Inactive paid one-time bills no longer appear as "Upcoming".
- **Calendar paid status** ([#163](https://github.com/otherworld-dev/budget/issues/163)): Now uses lastPaidDate instead of nextDueDate to determine paid months.
- **Bill date editing** ([#163](https://github.com/otherworld-dev/budget/issues/163)): Changing dueDay/dueMonth now recalculates nextDueDate from today.
- **Running balance pagination** ([#182](https://github.com/otherworld-dev/budget/issues/182)): Balance calculations now correct when same-date transactions span multiple pages.
- **Timezone issue in bill paid status**: `isBillPaidThisMonth` now parses dates as strings to avoid timezone drift.
- Removed debug `error_log` calls from BillService.
- Repair tool no longer flags daily/weekly/biweekly bills as stuck.

## [2.17.3] - 2026-05-03

### Fixed
- **Reconciliation marks 0 transactions** ([#175](https://github.com/otherworld-dev/budget/issues/175)): The finish reconciliation flow was querying for non-existent checkbox elements. Now correctly uses the selected transactions set.
- **Reconciled transaction indicator** ([#175](https://github.com/otherworld-dev/budget/issues/175)): Reconciled transactions now show a green left border in both transaction views.
- **Paid one-time bills showing as "Upcoming"** ([#163](https://github.com/otherworld-dev/budget/issues/163)): One-time bills that were paid but remained active are now detected and deactivated by the Data Repair tool. The stuck bills repair also no longer touches one-time bills.

## [2.17.2] - 2026-05-02

### Fixed
- **Finish Reconciliation error** ([#175](https://github.com/otherworld-dev/budget/issues/175)): "this.loadTransactions is not a function" error when completing reconciliation
- **Dashboard totals include excluded categories**: Transactions in categories marked "Exclude from reports" were still counted in the dashboard income/expense totals

## [2.17.1] - 2026-05-02

### Fixed
- **Reconciliation ignores statement date** ([#175](https://github.com/otherworld-dev/budget/issues/175)): The statement date field was collected but never sent to the backend. Reconciliation now calculates the account balance as of the statement date, excluding transactions after it.

## [2.17.0] - 2026-05-02

### Added
- **Exclude from reports** flag for categories: Categories can be marked as excluded from budget calculations, spending reports, and dashboard totals. Useful for investment adjustments, internal bookkeeping, or reimbursement categories.
- **Auto-match transfers after import** ([#178](https://github.com/otherworld-dev/budget/issues/178)): After importing bank statements, the app automatically scans for and links matching transfer pairs across accounts.
- **Pension DOB from Nextcloud profile** ([#173](https://github.com/otherworld-dev/budget/issues/173)): Pension projections now read your date of birth from your Nextcloud profile for accurate retirement age calculations. No separate setting needed.
- **Reconciliation completion** ([#175](https://github.com/otherworld-dev/budget/issues/175)): Finishing a reconciliation now persists the "Last Reconciled" date and marks checked transactions as reconciled.

### Fixed
- **Category totals now net credits against debits** ([#172](https://github.com/otherworld-dev/budget/issues/172)): Refunds/credits in a category now reduce the total instead of inflating it.
- **Transfer credits no longer carry category** ([#172](https://github.com/otherworld-dev/budget/issues/172)): The credit side of transfers no longer gets a category, preventing double-counting in category totals. Data Repair tool can clean existing data.
- **Debt payments count as expenses** ([#172](https://github.com/otherworld-dev/budget/issues/172)): Transfers to liability accounts (credit cards, loans, mortgages) now correctly count as expenses in dashboard totals instead of being excluded as internal transfers.
- **Stale bill duplicate detection** ([#163](https://github.com/otherworld-dev/budget/issues/163)): Data Repair tool now detects duplicate auto-generated transactions from previous billing cycles with different created_at timestamps.
- **Split badge missing in account detail** ([#176](https://github.com/otherworld-dev/budget/issues/176)): Split transaction indicator now shows in the account detail transaction list.
- **Transaction table header alignment** ([#177](https://github.com/otherworld-dev/budget/issues/177)): Table headers now match column alignment with data rows.
- **XSS in account detail view**: Transaction description, vendor, and category name now properly escaped in account detail rendering.
- **XSS in import filename**: Uploaded filename now escaped in import file details.

### Security
- Added array size limit (500) on reconciliation transaction IDs to prevent oversized queries
- Fixed output encoding in account detail transaction list and import file display

## [2.16.1] - 2026-04-29

### Fixed
- **Transactions with future date not marked as scheduled** ([#170](https://github.com/otherworld-dev/budget/issues/170)): Manually creating a transaction with a future date now auto-sets status to "scheduled". Previously only bill-generated transactions had this logic.
- **Factory reset fails** with JSON parse error — `BudgetSnapshotMapper.deleteAll()` returned void instead of int, causing a TypeError in the factory reset flow
- **Data Repair tool**: Added detection and repair of existing future-dated transactions incorrectly marked as cleared

## [2.16.0] - 2026-04-28

### Added
- **Multi-currency shared expenses** ([#168](https://github.com/otherworld-dev/budget/issues/168)): Shared expenses now track the transaction's account currency. Balances display per-currency lines (e.g., "Owes you ¥5,000" and "Owes you $50" separately). Settlements are created per-currency.
- **Data Repair tool**: New "Scan for Issues" button in Settings → Maintenance detects and fixes duplicate auto-generated transactions, stuck bill due dates, and balance inconsistencies
- **Bill payment duplicate detection**: When marking a bill as paid, the app checks for existing transactions that may already represent the payment and lets you link them instead of creating duplicates
- **In-app documentation**: Help panel and sidebar with searchable user documentation for all features

### Fixed
- **Bills not advancing due date when paid early** ([#163](https://github.com/otherworld-dev/budget/issues/163)): Paying a bill before its due date now correctly advances to the next cycle. Previously this caused balance corruption through duplicate auto-generated transactions.
- **Bank sync shows 0 imports** ([#166](https://github.com/otherworld-dev/budget/issues/166)): Fixed bank sync import count and PHP 8.4 nullable parameter deprecations
- **Mobile responsive layout**: Improved view header layout on mobile devices
- **Help panel navigation**: Help panel now updates content when navigating between pages

## [2.15.1] - 2026-04-27

### Fixed
- **Upgrade fails from pre-2.14 versions** ([#165](https://github.com/otherworld-dev/budget/issues/165)): Migrations 050, 051, and 053 used table/index names that exceeded database limits. Previously, fix migrations (054-056) would correct these, but users upgrading multiple versions at once would hit the broken migration before the fix could run. Now the original migrations create short table names directly, while fix migrations still handle renaming for users who already ran the old versions.

## [2.15.0] - 2026-04-27

### Added
- **Accounts tile customisation**: Unlock dashboard to access a gear icon on the Accounts tile — reorder accounts with drag-and-drop and toggle visibility per account
- **Projected Balance**: Account detail now shows both "Current Balance" and "Projected Balance" when scheduled transactions exist, with dimmed/italic styling on projected running balances

### Fixed
- **Migration fails on MariaDB** ([#164](https://github.com/otherworld-dev/budget/issues/164)): Renamed `budget_bank_connections` table to `budget_bc` — auto-generated PK name exceeded MariaDB's index name limit
- **Bill amount edit causes date jump** ([#163](https://github.com/otherworld-dev/budget/issues/163)): Editing a bill's amount no longer recalculates the due date; only actual changes to frequency/dueDay/dueMonth trigger recalculation
- **Paid bills disappear from calendar** ([#163](https://github.com/otherworld-dev/budget/issues/163)): Past months now remain visible in the bills calendar with strikethrough styling to indicate they've been paid

## [2.14.1] - 2026-04-26

### Fixed
- **Installation fails: table name too long** ([#162](https://github.com/otherworld-dev/budget/issues/162)): Renamed `budget_bank_account_mappings` to `budget_bam` to stay within Nextcloud's name limit
- **Recent Imports dashboard tile stuck on Loading** ([#157](https://github.com/otherworld-dev/budget/issues/157)): Implemented actual import history query and fixed container ID mismatch

## [2.14.0] - 2026-04-26

### Added
- **External Bank Sync (Beta)** ([#61](https://github.com/otherworld-dev/budget/issues/61)): Connect external bank accounts for automatic transaction imports
  - GoCardless provider for UK/Europe banks
  - SimpleFIN provider for US banks
  - Admin toggle (disabled by default) with experimental feature warning
  - Encrypted credential storage, daily background sync, duplicate detection
  - Account mapping between external and local accounts
- **Kazakhstani Tenge (KZT)** ([#154](https://github.com/otherworld-dev/budget/issues/154)): Added KZT currency with ₸ symbol
- **One-time transfers** ([#160](https://github.com/otherworld-dev/budget/issues/160)): Transfer form now supports one-time frequency

### Fixed
- **Dashboard tiles stuck on Loading** ([#157](https://github.com/otherworld-dev/budget/issues/157)): 11 Phase 2/3 dashboard tiles had no render methods — now display data correctly
- **Asset/liability colors inverted** ([#153](https://github.com/otherworld-dev/budget/issues/153)): Colors now match actual values; income budget progress uses correct semantics
- **Income amount not saving on update** ([#159](https://github.com/otherworld-dev/budget/issues/159)): Fixed `php://input` consumption issue in RecurringIncomeController

### Changed
- Updated German and Portuguese (Brazil) translations from Weblate

## [2.13.1] - 2026-04-21

### Fixed
- **Migration fails: "Primary index name too long"** ([#152](https://github.com/otherworld-dev/budget/issues/152)): Renamed `budget_budget_snapshots` table to `budget_bgt_snapshots` to stay within Nextcloud's 30-character index name limit
- **Budget tab does not show income transactions** ([#149](https://github.com/otherworld-dev/budget/issues/149)): Spending queries were hardcoded to debit transactions; income categories now correctly query credit transactions
- **Mark bill as paid fails** ([#151](https://github.com/otherworld-dev/budget/issues/151)): Regular bills and recurring income were still passing null description to transaction creation
- **German translation not loading** ([#150](https://github.com/otherworld-dev/budget/issues/150)): Compiled translation files were missing from the release; added compiled German and Portuguese translations

### Changed
- Updated German translations from Weblate

## [2.13.0] - 2026-04-21

### Added
- **Per-month budget adjustments**: Budget values can now differ between months. Click "Adjust budgets from this month" to create a new baseline that applies from that month onwards while preserving previous months' values
- **Budget snapshot system**: New `budget_budget_snapshots` table stores per-month budget overrides with automatic resolution chain
- **Parent category budget aggregation**: Parent categories now show the sum of their own budget plus all children's budgets, with a "Total" hint below the input

### Fixed
- **Parent category spending not showing** ([#144](https://github.com/otherworld-dev/budget/issues/144)): Parent categories now aggregate children's spending and budgets correctly
- **Spending by Category shows wrong data on first dashboard load** ([#147](https://github.com/otherworld-dev/budget/issues/147))
- **Dashboard tile header links not navigating** ([#146](https://github.com/otherworld-dev/budget/issues/146))
- **Budget page month selector not filtering spending** ([#148](https://github.com/otherworld-dev/budget/issues/148))
- **Bill transaction creation fails with null description** ([#145](https://github.com/otherworld-dev/budget/issues/145))

### Changed
- Reports, alerts, and dashboard now use snapshot-resolved budgets for accurate per-month reporting
- Budget aggregate hint updates immediately when editing budget inputs (no reload needed)
- Improved translation documentation in README

## [2.12.1] - 2026-04-20

### Added
- **Nextcloud user integration for shared expenses**: Add contacts by selecting Nextcloud users from a dropdown instead of manually entering names ([#143](https://github.com/otherworld-dev/budget/issues/143))
- **User dropdown for budget sharing**: Share your budget by selecting users from a dropdown instead of typing exact usernames
- **User search API**: New endpoint for searching Nextcloud users by name or username

### Changed
- Contacts can now be linked to Nextcloud user accounts (optional `nextcloudUserId` field)
- German translation updates via Weblate

## [2.12.0] - 2026-04-17

### Added
- **Unrealised P&L for investment/crypto accounts**: Display unrealised profit and loss based on current market value vs cost basis ([#59](https://github.com/otherworld-dev/budget/issues/59))
- **Interest accrual for loans and credit cards**: Automatic interest calculation and accrual for loan and credit card accounts ([#73](https://github.com/otherworld-dev/budget/issues/73))
- **New translation**: German via Weblate

### Fixed
- **Security and precision fixes for interest accrual**: Improved input validation and decimal precision
- **Interest tracking checkbox sizing**: Checkbox now matches form UI styling

## [2.11.2] - 2026-04-16

### Fixed
- **Improved color contrast for amounts and progress bars**: Better visibility across all pages
- **Restore Unlock Dashboard button text on mobile**: Button text was missing on small screens
- **Mobile navigation toggle not working and mispositioned** ([#130](https://github.com/otherworld-dev/budget/issues/130))

## [2.11.1] - 2026-04-16

### Fixed
- **Translator placeholder protection**: Added translator comments to notification strings warning not to translate `{placeholder}` names, and configured Weblate placeholder check ([#140](https://github.com/otherworld-dev/budget/issues/140))

## [2.11.0] - 2026-04-16

### Added
- **Granular budget sharing between Nextcloud users**: Share accounts, categories, budgets, and savings goals with other Nextcloud users with read/write permissions ([#23](https://github.com/otherworld-dev/budget/issues/23))
- **Duplicate transaction option**: Quickly duplicate an existing transaction ([#138](https://github.com/otherworld-dev/budget/issues/138))
- **Skip payment option for recurring bills**: Skip a bill payment and advance to the next due date ([#132](https://github.com/otherworld-dev/budget/issues/132))
- **New translations**: Spanish, French, Russian, Portuguese (Brazil) via Weblate

### Fixed
- **Category drag-and-drop throws DOM insertBefore error**: Fixed drag-and-drop reordering of categories
- **Cannot change subcategory to top-level category** ([#141](https://github.com/otherworld-dev/budget/issues/141))
- **Recent Transactions dashboard tile shows empty** ([#139](https://github.com/otherworld-dev/budget/issues/139))
- **Auto-generated bill/income transactions use null description** ([#137](https://github.com/otherworld-dev/budget/issues/137))
- **Undo mark-as-paid now properly deletes created transactions** ([#136](https://github.com/otherworld-dev/budget/issues/136))
- **Shared expenses overhaul**: Fixed settlements, badges, and UI layout ([#134](https://github.com/otherworld-dev/budget/issues/134))
- **Standardize positive/negative amount colors** with CSS custom properties ([#133](https://github.com/otherworld-dev/budget/issues/133))
- **Security audit fixes**: Added missing write-access checks and input validation
- **Database review fixes**: Cascade delete and parameter type corrections
- **Frontend review fixes**: Error handling, partial saves, and performance improvements

## [2.10.2] - 2026-04-13

### Fixed
- **Tag filter checkmark visibility improved**: Checkmarks in tag filter dropdowns are now visible, and "include untagged" is unchecked by default ([#128](https://github.com/otherworld-dev/budget/issues/128))
- **bcmath dependency removed from migration**: Removed bcmath requirement from migration code and declared it in info.xml ([#131](https://github.com/otherworld-dev/budget/issues/131))
- **Mobile navigation toggle for collapsed sidebar**: Sidebar navigation toggle now works correctly on mobile when sidebar is collapsed

## [2.10.1] - 2026-04-12

### Fixed
- **Tag/category dropdown selection broken on Safari/WebKit**: Moved selection logic from click to mousedown event to fix dropdowns not responding to clicks in Safari, DuckDuckGo, and other WebKit browsers ([#128](https://github.com/otherworld-dev/budget/issues/128))

## [2.10.0] - 2026-04-11

### Added
- **Full internationalization (i18n) support**: All user-facing strings are now translatable, enabling multilingual translations via Weblate
- **Multi-currency bill display and split templates**: Bills now show amounts in their native currency with base-currency equivalents, and split templates support multi-currency accounts ([#126](https://github.com/otherworld-dev/budget/issues/126), [#121](https://github.com/otherworld-dev/budget/issues/121))

### Fixed
- **Stale event listeners breaking tag filter in reports**: Prevented duplicate event listeners from accumulating and causing tag filters to malfunction ([#128](https://github.com/otherworld-dev/budget/issues/128))
- **Long tag names cut off in transaction list**: Tag names are no longer truncated in the transaction list display

## [2.9.0] - 2026-04-10

### Added
- **Global tags support**: Tags can now be created globally and shared across all categories ([#109](https://github.com/otherworld-dev/budget/issues/109))
- **Creation date filter for transactions**: Filter transactions by when they were created in the app, separate from the transaction date ([#127](https://github.com/otherworld-dev/budget/issues/127))
- **Account filter on bills calendar report**: Filter the bills calendar by specific accounts ([#105](https://github.com/otherworld-dev/budget/issues/105))
- **Fiat equivalent display on non-base-currency accounts**: Accounts in foreign currencies now show their equivalent value in your base currency ([#58](https://github.com/otherworld-dev/budget/issues/58))
- **Deletion warnings and duplicate transaction detection**: Warns before deleting transactions and detects potential duplicates during entry ([#115](https://github.com/otherworld-dev/budget/issues/115))
- **Info notice on Tags page**: Explains the difference between global and category-specific tags

### Fixed
- **Pre-existing test failures**: Fixed test failures across 6 test files including AccountServiceTest dependency issues

## [2.8.8] - 2026-04-08

### Added
- **LATAM currencies and zero-decimal fiat display**: Added support for Latin American currencies (ARS, BRL, CLP, COP, PEN, UYU) and fixed display for zero-decimal fiat currencies ([#123](https://github.com/otherworld-dev/budget/issues/123))
- **Transfer target account name in transaction table**: Transaction table now shows the target account name for transfer transactions ([#116](https://github.com/otherworld-dev/budget/issues/116))

### Fixed
- **Scheduled transactions incorrectly affect account balance**: Scheduled (future) transactions were included in the stored account balance; a migration recalculates all balances to exclude them ([#115](https://github.com/otherworld-dev/budget/issues/115))
- **Tags not saved when creating a new transaction**: Tags were silently dropped when creating transactions ([#125](https://github.com/otherworld-dev/budget/issues/125))
- **Account and category filters reset when toggling filter panel**: Opening or closing the filter panel cleared the selected account and category filters ([#117](https://github.com/otherworld-dev/budget/issues/117))
- **Bill/income name populates vendor field instead of description**: Creating a transaction from a bill or income item put the name in the vendor field rather than the description ([#120](https://github.com/otherworld-dev/budget/issues/120))
- **Entity updates silently fail due to method_exists on magic methods**: Updates to entities using magic setter methods were silently ignored ([#118](https://github.com/otherworld-dev/budget/issues/118))
- **Debt payoff recommendation uses hardcoded GBP symbol**: Debt payoff planner now uses the user's configured currency symbol instead of £ ([#122](https://github.com/otherworld-dev/budget/issues/122))
- **Balance recalculation fails on PostgreSQL with invalid date**: Fixed a PostgreSQL-specific error when recalculating balances with null or invalid dates ([#124](https://github.com/otherworld-dev/budget/issues/124))
- **Bill payment and scheduling bugs causing balance discrepancies**: Fixed multiple issues with bill payments and scheduling that led to incorrect account balances ([#115](https://github.com/otherworld-dev/budget/issues/115))
- **Import rules losing criteria and actions during data re-import**: Re-importing rules from backup data could overwrite existing criteria and actions ([#119](https://github.com/otherworld-dev/budget/issues/119))

## [2.8.7] - 2026-03-29

### Fixed
- **Parent category dropdown not working when editing subcategories**: The parent dropdown failed to show or pre-select the current parent when editing subcategories ([#111](https://github.com/otherworld-dev/budget/issues/111))
- **Map income/expense to credit/debit in rule type actions**: Import rules with "set type" action stored income/expense instead of the internal credit/debit values, causing the type to appear empty on affected transactions ([#110](https://github.com/otherworld-dev/budget/issues/110))

## [2.8.6] - 2026-03-29

### Fixed
- **Hide Transfer option when editing transactions**: Transfer type is no longer shown in the type dropdown when editing existing transactions ([#108](https://github.com/otherworld-dev/budget/issues/108))
- **Use server-side data for categories view**: Categories view now fetches fresh data from the server instead of using stale client-side transactions ([#106](https://github.com/otherworld-dev/budget/issues/106))
- **Include pensions and assets in Net Worth calculation**: Net Worth dashboard widget now correctly includes pension and asset values ([#107](https://github.com/otherworld-dev/budget/issues/107))

## [2.8.5] - 2026-03-27

### Added
- **Asset value history dashboard widget**: Track asset values over time with a change indicator showing growth/decline ([#92](https://github.com/otherworld-dev/budget/issues/92))
- **Account filtering on dashboard widgets**: Filter dashboard widgets by specific accounts ([#71](https://github.com/otherworld-dev/budget/issues/71))
- **Minimum payment field on account edit form**: Track minimum payments for credit card and loan accounts ([#102](https://github.com/otherworld-dev/budget/issues/102))

### Fixed
- **Hierarchical nested category dropdowns everywhere**: All category dropdowns now show the full parent/child hierarchy consistently ([#104](https://github.com/otherworld-dev/budget/issues/104))
- **Quick Add Transaction widget not populating accounts and categories**: Widget now correctly loads account and category options
- **Central currency list for asset and pension dropdowns**: Asset and pension forms now use the same currency list as the rest of the app ([#103](https://github.com/otherworld-dev/budget/issues/103))
- **Duplicate category creation and renaming**: Prevent creating or renaming categories to names that already exist
- **Show actual error message when category create/update fails**: Error responses now display the server's message instead of a generic error
- **Allow clearing category, vendor, notes, and reference on transactions**: These fields can now be set back to empty ([#98](https://github.com/otherworld-dev/budget/issues/98))
- **Handle BOM and metadata preamble in DKB CSV imports**: DKB bank exports with byte-order marks and header metadata are now parsed correctly ([#100](https://github.com/otherworld-dev/budget/issues/100))

## [2.8.4] - 2026-03-26

### Added
- **Running balance column on transactions table**: Bank-statement-style cumulative balance column that shows the account balance at each transaction. Auto-hides when viewing multiple accounts or using non-date sorting/filters ([#79](https://github.com/otherworld-dev/budget/issues/79))
- **Bi-weekly frequency for bills, income, and transfers**: New bi-weekly option across all frequency dropdowns ([#88](https://github.com/otherworld-dev/budget/issues/88))
- **One-time income support**: Non-recurring income entries that auto-deactivate after being marked as received; also adds semi-annually frequency to income ([#91](https://github.com/otherworld-dev/budget/issues/91))
- **Redesigned Match All with scan/review flow**: Split bulk-match into separate scan and link steps with a pre-scan config dialog for date window and auto/review mode. Adds currency check to prevent cross-currency matching and fixes N+1 account queries ([#82](https://github.com/otherworld-dev/budget/issues/82))

### Fixed
- **Recurring bill payment not creating transaction for current period**: Marking a recurring bill as paid only created a scheduled transaction for the next period — the current payment was never recorded. Now finds and clears any pre-existing scheduled transaction, or creates a new cleared one ([#99](https://github.com/otherworld-dev/budget/issues/99))
- **Pension return rate displayed as decimal in edit form**: The edit form showed the raw decimal (e.g. 0.05) instead of the percentage (5%). Now correctly converts between display and storage formats ([#101](https://github.com/otherworld-dev/budget/issues/101))
- **Reconciliation using wrong balance**: Reconciliation used the raw stored balance (including future scheduled deductions) instead of the adjusted current balance shown on the account card

## [2.8.3] - 2026-03-25

### Added
- **Create transaction when marking recurring income as received**: Marking income as received now automatically creates a corresponding transaction in the linked account, so income appears in transaction history and reports ([#99](https://github.com/otherworld-dev/budget/issues/99))

### Fixed
- **2-digit year dates in CSV import**: CSV files using 2-digit year date formats (e.g. `25.03.26`) are now parsed correctly ([#100](https://github.com/otherworld-dev/budget/issues/100))

## [2.8.2] - 2026-03-23

### Added
- **Tag filter on transaction list**: Filter transactions by tag directly from the transaction page ([#96](https://github.com/otherworld-dev/budget/issues/96))
- **Split type filter and account filter matching**: Filter transactions by split type (unsplit, split parent, split child); account filter options now match the accounts dropdown ([#97](https://github.com/otherworld-dev/budget/issues/97))

### Fixed
- European-format zeros (e.g. `0,00`) in dual-column CSV import no longer treated as valid amounts ([#95](https://github.com/otherworld-dev/budget/issues/95))
- Bill name field clarified as "Vendor / Payee" to match its actual purpose ([#94](https://github.com/otherworld-dev/budget/issues/94))
- Removed undefined `distinct()` call in QueryFilterBuilder that could cause errors on some databases
- Category dropdown clipped by `overflow:hidden` on table cells
- Search filter inputs now span full width of the filter grid

## [2.8.1] - 2026-03-23

### Added
- **Import and Export buttons on account details page**: Quick access to import statements and export transactions directly from account view
- **Improved account reconciliation**: Adjustment transactions created automatically when reconciliation reveals a balance discrepancy; UX improvements to reconciliation flow

### Fixed
- Filter panel layout tidied up; removed unused more-actions button
- Empty-state message now spans full table width in account transactions view
- Account header condensed into a single row for cleaner layout
- Dark green text colors brightened for dark mode readability across account pages and pagination
- Account pagination centered properly
- Correct error message shown when attempting to delete an account that still has transactions
- Institution field not persisting on account edit due to duplicate element ID
- Account form group spacing and credit limit field margin

## [2.8.0] - 2026-03-22

### Added
- **Redesigned category details panel**: Spending breakdown chart with enhanced analytics showing monthly trends, top vendors, and budget progress ([#88](https://github.com/otherworld-dev/budget/issues/88))
- **Redesigned assets page**: Styled asset cards with full-page detail view replacing the previous list layout
- **Redesigned transaction actions**: More-actions dropdown replaced with a horizontal icon toolbar for faster access
- **Consistent date formatting**: Replace native date inputs with flatpickr across the app so the user's chosen date format is used everywhere — transaction forms, filters, inline editing ([#72](https://github.com/otherworld-dev/budget/issues/72))
- **Tag set editing**: Edit existing tag sets and tags with duplicate name validation ([#90](https://github.com/otherworld-dev/budget/issues/90))
- **Inline amount editor**: Simplified to text-only input with automatic type detection based on sign (positive = income, negative = expense)

### Fixed
- **Category dropdown not working**: Categories stopped appearing in transaction dropdown after a recent UI update ([#87](https://github.com/otherworld-dev/budget/issues/87))
- **NC33 background job error**: Log error when starting Nextcloud 33 with Budget enabled ([#86](https://github.com/otherworld-dev/budget/issues/86))
- **Interest rate limit**: Error saving account when interest rate exceeds 9.99%; widened column precision from DECIMAL(5,4) to DECIMAL(7,4) ([#74](https://github.com/otherworld-dev/budget/issues/74))
- **Liability sign/color inversion**: Liability account cards showed a forced negative sign on positive balances; Total Assets summary used static green color even when negative ([#85](https://github.com/otherworld-dev/budget/issues/85))
- **Liability totals incorrect**: Totals now net credits against debt instead of using absolute values; cards distinguish owed vs credit balance
- **One-time bill transactions not created**: Marking a one-time bill as paid did not create a transaction or deduct from account balance because the bill was deactivated before the transaction creation check ([#89](https://github.com/otherworld-dev/budget/issues/89))
- **One-time bill payment date**: Payment transactions now use today's date and are marked as cleared instead of scheduled
- **Dashboard tile reordering errors**: "Failed to save widget order" and "Failed to save dashboard lock state" errors caused by race conditions during rapid drag-and-drop; settings saves are now debounced ([#77](https://github.com/otherworld-dev/budget/issues/77))
- **Add Tiles menu closing**: Menu no longer closes when selecting tiles
- **Asset detail edit button broken**: Edit button in asset detail panel did nothing due to a button ID mismatch between template and JavaScript ([#76](https://github.com/otherworld-dev/budget/issues/76))
- **Asset edit modal crash**: Annual rate field ID mismatch caused the modal to fail on open
- **Split transaction cannot be undone**: The "Unsplit Transaction" button existed but was never shown or connected to its handler; now visible when editing a split transaction ([#75](https://github.com/otherworld-dev/budget/issues/75))
- **Split indicator badge missing**: Split transactions now show the indicator badge; split modal auto-fills remaining balance
- **Inline account change**: Support changing a transaction's account via inline edit ([#70](https://github.com/otherworld-dev/budget/issues/70))
- **Transaction action buttons overflowing**: Prevent action buttons from being pushed into adjacent columns by long text; editable cell overlay no longer blocks the actions column
- **Tag set edit button not wired up**: Edit button now works; fixed related categories navigation issue
- **"Use Default Categories" failing**: JSON parse error when applying default categories
- **Sidebar search overlap**: Search text no longer overlaps the search icon
- **Theme consistency**: Category settings button, configure columns button, and reconciliation panel now use Nextcloud theme variables

## [2.7.2] - 2026-03-09

### Fixed
- **Multi-currency account totals**: Account list totals now correctly convert balances to the user's default currency; asset value editing saves properly ([#68](https://github.com/otherworld-dev/budget/issues/68))
- **Action buttons disappearing**: Prevent action buttons from being pushed off-screen by long text in transaction and account views ([#69](https://github.com/otherworld-dev/budget/issues/69))
- **Opening balance not persisting on edit**: Editing an account now correctly saves the opening balance and auto-recalculates the stored balance ([#64](https://github.com/otherworld-dev/budget/issues/64))
- **Missing NetWorthSnapshotJob registration**: Background job was not registered in `info.xml`, preventing automatic net worth snapshots ([#67](https://github.com/otherworld-dev/budget/issues/67))

### Improved
- Manual exchange rate modal visual refinements for better readability and spacing

## [2.7.1] - 2026-03-07

### Fixed
- **Migration failure on upgrade from 2.6.x to 2.7.0**: `Undefined constant OCP\IDBConnection::PARAM_INT` in opening balance migration — used wrong constant class ([#66](https://github.com/otherworld-dev/budget/issues/66))
- **Log error spam from missing notification icon**: Notifier referenced non-existent `app-dark.svg`, causing RuntimeException on every notification poll ([#65](https://github.com/otherworld-dev/budget/issues/65))

## [2.7.0] - 2026-03-07

### Added
- **Opening balance tracking**: New `opening_balance` column on accounts separates the initial balance from transaction-derived running totals. Existing accounts are back-calculated automatically during migration ([#64](https://github.com/otherworld-dev/budget/issues/64))
- **Recalculate Account Balances**: New maintenance tool in Settings recalculates all account balances from opening balance + transaction history ([#64](https://github.com/otherworld-dev/budget/issues/64))
- **Opening balance field on account edit**: Edit an account's opening balance directly; contextual labels show "Starting Balance" on create and "Current Balance" on edit
- **Comprehensive unit test suite**: 1,045 tests covering all services, mappers, controllers, and edge cases

### Fixed
- Account balance corruption when editing account details — the display balance (excluding future transactions) was incorrectly written back as the stored balance ([#64](https://github.com/otherworld-dev/budget/issues/64))
- Import preview showing "Uncategorized" for all transactions despite matching import rules ([#64](https://github.com/otherworld-dev/budget/issues/64))
- Money market accounts invisible on Accounts page due to missing account type in filter ([#64](https://github.com/otherworld-dev/budget/issues/64))
- Account balances not refreshing after importing transactions ([#64](https://github.com/otherworld-dev/budget/issues/64))
- Year-over-Year report and Bills Calendar export functionality ([#62](https://github.com/otherworld-dev/budget/issues/62))
- Dashboard charts auto-regenerate when switching accounts ([#62](https://github.com/otherworld-dev/budget/issues/62))

## [2.6.1] - 2026-03-05

### Fixed
- Database migration failure: table name `budget_manual_exchange_rates` exceeded Nextcloud's 27-character limit ([#62](https://github.com/otherworld-dev/budget/issues/62))

## [2.6.0] - 2026-03-05

### Added
- **Configurable budget cycle start day**: Set a custom start day for budget periods instead of always using the 1st of the month ([#54](https://github.com/otherworld-dev/budget/issues/54))
- **Exchange rate support for non-ECB currencies**: Currencies not covered by the European Central Bank now fetch rates from fallback providers ([#55](https://github.com/otherworld-dev/budget/issues/55))
- **Transaction status column**: Scheduled future transactions can be excluded from reports and balance calculations ([#56](https://github.com/otherworld-dev/budget/issues/56))

### Fixed
- Reports account filtering, year-over-year filtering, and export errors ([#62](https://github.com/otherworld-dev/budget/issues/62))
- Category text unreadable in light theme ([#17](https://github.com/otherworld-dev/budget/issues/17))
- Import rule matching now uses v2 schema during file import ([#57](https://github.com/otherworld-dev/budget/issues/57))
- Bills page title changed from "Recurring Bills" to "Bills"

## [2.5.0] - 2026-03-02

### Added
- **Assets section**: Track non-cash assets (real estate, vehicles, jewelry, collectibles) with value snapshots, appreciation/depreciation projections, and net worth integration ([#52](https://github.com/otherworld-dev/budget/issues/52))
  - CRUD management with 11 REST endpoints
  - Value history charts and projection charts
  - Dashboard hero tile for total asset worth
  - Net worth and factory reset integration

### Fixed
- Parent category dropdown showing wrong type when creating Income categories ([#53](https://github.com/otherworld-dev/budget/issues/53))

## [2.4.0] - 2026-03-02

### Added
- **Cryptocurrency account type**: Static cryptocurrency tracking with 25 supported currencies (BTC, ETH, XRP, SOL, DOGE, etc.), correct decimal precision, and encrypted wallet address field ([#47](https://github.com/otherworld-dev/budget/issues/47))
- **Multi-currency dashboard aggregations**: Hero tiles, net worth, trend data, and cash flow reports convert all account values to the user's default currency before summing. Exchange rates fetched from ECB (fiat) and CoinGecko (crypto) with daily background updates ([#52](https://github.com/otherworld-dev/budget/issues/52))
- **Recurring bill end dates**: Optional end date or remaining payment count on bills; bills auto-deactivate when conditions are met and annual overview respects constraints ([#46](https://github.com/otherworld-dev/budget/issues/46))
- **Unit tests**: 133 new tests across AccountService, AuthService, CategoryService, TagSetService, and TransactionService

### Fixed
- Bill mark-as-paid now uses the bill's due date instead of today's date, preventing wrong billing period from being marked paid ([#51](https://github.com/otherworld-dev/budget/issues/51))
- Bill status badge colors use explicit values instead of Nextcloud CSS variables for reliable contrast ([#51](https://github.com/otherworld-dev/budget/issues/51))
- Blank pagination pages after bulk actions caused by `?int` category parameter discarding 'uncategorized' string value; reset page to 1 after bulk operations ([#50](https://github.com/otherworld-dev/budget/issues/50))
- CSV date parsing for DD/MM/YYYY format ([#48](https://github.com/otherworld-dev/budget/issues/48))
- Bill date timezone bug and added one-time bill frequency ([#39](https://github.com/otherworld-dev/budget/issues/39))
- Pension edit modal redesigned with form-section layout; fixed missing field persistence for expectedReturnRate, retirementAge, and transferValue
- Pension summary and projections now convert to base currency before aggregating
- Dashboard pension worth tile uses base currency instead of first account's currency
- `getPrimaryCurrency()` replaced with user's `default_currency` setting instead of balance-weighted heuristic
- Income summary API returns correct keys for page tiles (expectedThisMonth, monthlyTotal, receivedThisMonth, activeCount)

### Changed
- Added `ext-bcmath` PHP extension dependency

## [2.3.1] - 2026-02-22

### Fixed
- CSV import crash (`array_combine()` error) when bank exports include metadata preamble rows before column headers (e.g. Swiss bank CSVs) ([#11](https://github.com/otherworld-dev/budget/issues/11))
- UTF-8 BOM in CSV files polluting the first column header name

## [2.3.0] - 2026-02-19

### Added
- **Pending transaction indicator**: Future-dated transactions display with muted opacity, italic text, and an orange "Pending" badge ([#39](https://github.com/otherworld-dev/budget/issues/39))
  - Status filter (All / Cleared / Pending) in main transactions and account detail views
- **Expanded currency support**: Added 25+ new currencies covering Americas, Europe, Asia-Pacific, Middle East, and Africa (45 total)
- **Custom toast notifications**: Built-in toast notification system replacing deprecated `OC.Notification` calls

### Fixed
- Account detail filters (category, type, status, date range, amount range, search) not passed to transactions API ([#43](https://github.com/otherworld-dev/budget/issues/43))
- PostgreSQL compatibility: cast date column to CHAR before SUBSTR for month extraction ([#41](https://github.com/otherworld-dev/budget/issues/41))
- Reports: exclude transfers from aggregate income/expense totals in all-accounts view to prevent double-counting

### Removed
- Non-functional in-app theme toggle (light/dark/system) — the app correctly inherits Nextcloud's global theme via CSS variables ([#44](https://github.com/otherworld-dev/budget/issues/44))
- Hardcoded dark mode CSS overrides from rules builder components

## [2.2.1] - 2026-02-09

### Fixed
- Cannot update account after creation when IBAN or other banking details are provided ([#38](https://github.com/otherworld-dev/budget/issues/38))
  - Encrypted banking fields (IBAN, account number, routing number, sort code, SWIFT/BIC) exceeded column length limits
  - Widened all encrypted columns from 10-100 chars to 512 chars to accommodate AES-CBC encrypted output (~232 chars)

## [2.2.0] - 2026-02-08

### Added
- **Tag-linked savings goals**: Link savings goals to tags so current amount is automatically calculated from the sum of tagged transactions
  - Tag dropdown in goal modal with options grouped by tag set
  - Auto-tracked badge and disabled manual amount entry for linked goals
  - Goals without a linked tag continue to use manual tracking
- **Tag selection in bills**: Assign tags from category tag sets when creating or editing bills
  - Dynamic tag dropdowns load based on selected category
  - Tags stored on bill entity and applied to generated transactions
- **Tag selection in recurring transfers**: Assign category and tags to recurring transfers
  - Category dropdown and dynamic tag selectors in transfer modal
  - "Create transactions now" checkbox to immediately generate tagged transactions
  - Tags automatically applied to transactions created via auto-pay

### Fixed
- Budget period conversion rounding errors and inconsistent summary cards ([#35](https://github.com/otherworld-dev/budget/issues/35))
  - Increased `budget_amount` column precision from DECIMAL(15,2) to DECIMAL(15,6) for accurate intermediate conversions
  - Removed premature 2-decimal rounding in budget proration; round only for display
  - Normalized all category budgets to monthly in summary cards for consistent totals
- Goal modal form groups missing top margin spacing

## [2.1.2] - 2026-02-07

### Fixed
- App store screenshot display - corrected repository name in screenshot URL from Nextcloud-Budget to Budget

## [2.1.1] - 2026-02-07

### Fixed
- Critical database migration error preventing fresh installations: "Column is type Bool and also NotNull, so it can not store false"
- Fixed 4 boolean columns incorrectly created with NOT NULL constraint in migrations 001000024, 001000026, and 001000027:
  - `budget_import_rules.stop_processing`
  - `budget_bills.auto_pay_enabled`
  - `budget_bills.auto_pay_failed`
  - `budget_bills.is_transfer`
- Added cleanup migration (Version001000028) to fix existing installations that already ran broken migrations
- All boolean columns now use `'notnull' => false` as required by Nextcloud's DBAL for cross-database compatibility
- Updated CLAUDE.md with critical boolean column requirements to prevent future occurrences

## [2.1.0] - 2026-02-07

### Added
- **Bills Calendar Report**: Annual overview showing which months bills are due ([#32](https://github.com/otherworld-dev/budget/issues/32))
  - Annual overview table with bill amounts by month
  - Monthly totals bar chart and color-coded heatmap view
  - Year selector (current year ± 2 years)
  - Filter by bill status (active/inactive/all)
  - Option to include/exclude recurring transfers
  - Toggle between table and heatmap visualization
  - Supports all bill frequencies (daily, weekly, monthly, quarterly, yearly, custom)
- **Recurring Transfers**: Track recurring transfers between accounts ([#36](https://github.com/otherworld-dev/budget/issues/36))
  - Define recurring transfers with auto-pay option
  - Transaction description pattern for import matching
  - Monthly equivalent calculation for different frequencies
  - Integrated with bills system infrastructure
  - Summary cards showing active, due, and completed transfers
  - Filtering tabs (All, Due Soon, Overdue, Completed)
- **Advanced Rules Engine**: Complete redesign of import rules system
  - Visual query builder for complex boolean expressions (AND/OR/NOT operators)
  - Support for nested criteria groups with unlimited depth
  - Multiple action types: category, vendor, notes, tags, account, type, reference
  - Action priority ordering and behavior settings (always, if_empty, append, merge, replace)
  - Preview matches before saving rules to test criteria
  - Run rules immediately on existing transactions
  - Comprehensive unit test coverage (50+ tests for CriteriaEvaluator and RuleActionApplicator)
  - Auto-migration of v1 rules to v2 format when edited
- **Auto-Pay Bills**: Automatic bill payment when due date arrives
  - Auto-pay checkbox in bill form (requires account to be set)
  - Notifications for successful payments and failures
  - Auto-disable on failure to prevent retry loops
  - Status badges on bill cards showing auto-pay state
  - Manual payment resets failed state
- **Future Bill Transactions**: Create future transactions for better cash flow planning
  - Option to create future transaction when adding bills
  - Auto-generate transaction when marking bills as paid
  - Link bills to transactions via bill_id column
  - Enhanced TransactionService with createFromBill() method
- **Transfer Transaction Creation**: Create transfers directly from transaction form
  - Select "Transfer" type to create linked debit/credit transactions
  - Automatic account linking between source and destination
  - Reuses existing transaction matching infrastructure
- **Dynamic Budget Period Switching**: Change budget period with automatic pro-rating
  - Switch between weekly, monthly, quarterly, and yearly periods
  - Automatic budget amount pro-rating between periods (e.g., £12,000 yearly = £1,000 monthly)
  - Spending recalculation for selected period's date range
- **Net Worth Tracking Enhancements**: Improved net worth history display
  - Show when last automatic snapshot was taken (hours/days ago)
  - Status indicator displaying last snapshot information
  - Improved empty state messaging with better user guidance

### Improved
- **Import Rules UI**: Completely redesigned modal interface
  - Modern, space-efficient layout with 1400px width
  - Inline layout for name and priority fields
  - Visual CriteriaBuilder and ActionBuilder components
  - Simplified "Apply Rules" modal that auto-applies all active rules
  - Enhanced checkbox design with card-like styling
  - Better visual hierarchy and improved spacing
- **Currency Symbol Placement**: Correct positioning for suffix currencies ([#34](https://github.com/otherworld-dev/budget/issues/34))
  - Swedish, Norwegian, Danish kronas now display as "500 kr" instead of "kr500"
  - Swiss franc follows ISO 4217 standard positioning
  - Position-aware formatting with CURRENCY_CONFIG metadata
  - Both formatCurrency() and formatCurrencyCompact() updated
- **Dashboard Tiles**: Auto-update when transactions or budgets change
  - Automatic refresh after transaction create/update/delete operations
  - Auto-refresh when budget amounts are modified
  - Fixed race conditions by awaiting loadInitialData before rendering
  - Optimized spending chart layout with detailed breakdown list

### Fixed
- **Timezone Date Calculations**: Resolve month-off-by-one errors ([#27](https://github.com/otherworld-dev/budget/issues/27))
  - Transactions no longer appear in wrong month for users in non-UTC timezones
  - Added timezone-safe date formatting utilities: formatDateForAPI(), getTodayDateString(), getMonthStart(), getMonthEnd()
  - Fixed budget spending queries and dashboard date ranges
  - Ensures all date ranges use user's local timezone consistently
- **Transaction Filters**: Filters now properly apply to transaction table
  - Category, type, amount range, search, and date filters work correctly
  - Filters auto-update on every change for consistent behavior
  - Fixed state management between app and module instances
  - Added missing filter parameters to loadTransactions() API call
- **Account Balance Calculations**: Exclude future-dated transactions
  - Balances reflect actual state as of today
  - Affects dashboard, accounts page, net worth calculations, and forecasts
  - Future bill transactions no longer affect current balance
- **Bill Auto-Pay Validation**: Proper account requirement handling
  - Auto-pay requires account to be set (validated frontend and backend)
  - Auto-pay checkbox disabled without account selection
  - Clear UI feedback for validation requirements
- **Rule Migration System**: Fix v1 to v2 migration issues
  - Properly wrap migrated v1 conditions in groups for CriteriaBuilder
  - Detect and re-migrate broken v2 rules with null criteria
  - Schema version now reliably saved during migration
  - Auto-fix legacy broken structures when rules are opened in UI
  - Detailed console logging for debugging migration decisions
- **Transaction Edit Button**: Fix for old transactions on accounts page
  - Fetch transaction from API when not found in local state
  - Ensures edit functionality works for all historical transactions
- **Routing Issues**: Fix 404/500 errors on specific endpoints
  - Year-over-Year API using correct TransactionMapper method (findAllByUserAndDateRange)
  - Uncategorized transactions endpoint route ordering fixed (specific paths before {id} patterns)
  - Account balance auto-update after adding transactions
- **Category Update Endpoint**: Add missing budgetPeriod parameter support
  - Fixes "No valid fields to update" error when changing budget periods
  - Validation for monthly, weekly, quarterly, and yearly periods
- **Modal Close Behavior**: Rules modals now properly close after save
  - Added rule-modal and apply-rules-modal to hideModals list
  - Prevents modals staying open after successful operations
- **Import Rule Type Casting**: Fix TypeError in category/account ID validation
  - Cast category and account IDs to int in RuleActionApplicator
  - JSON sends IDs as strings but PHP strict typing requires int
  - Resolves 500 error when creating rules with category/account actions
- **Dashboard Data Accuracy**: Improved trend chart and tile calculations
  - Budget Remaining tile property name handling fixed
  - Spending by Category chart handles API array data format correctly
  - Chart layout optimized with detailed breakdown showing percentages
  - Increased chart size from 280px to 320px for better visibility

## [2.0.5] - 2026-02-03

### Added
- **Custom frequency pattern for bills**: Select specific months when irregular bills occur (e.g., bills in January, June, and July only)
  - New "Custom" frequency option in bill creation/editing modal
  - Interactive month selector with modern tile-based UI design
  - Selected months show full primary color background with checkmark indicators
  - Smooth hover animations and responsive grid layout (4/3/2 columns for desktop/tablet/mobile)
  - Automatic next due date calculation based on selected month patterns
  - Handles year wrapping and month-end edge cases (e.g., day 31 in February)
  - Monthly equivalent calculations for budget summaries
  - Pattern stored as JSON: `{"months": [1, 6, 7]}` for flexibility

### Improved
- Enhanced month selector UI with hidden checkboxes and clean tile design
- Better visual feedback for selected months in bill frequency picker

## [2.0.4] - 2026-02-03

### Fixed
- Re-release with corrected build configuration excluding development files from distribution package

## [2.0.3] - 2026-02-03

### Fixed
- Missing `deleteByTag()` method in TransactionTagMapper causing HTTP 500 errors when deleting categories with tag sets
- Categories with subcategories can now be deleted recursively - cascade delete now removes all child categories and their tag sets automatically

## [2.0.2] - 2026-02-03

### Fixed
- Foreign key constraint incorrectly formed error during migration 001000022
- Removed all database foreign key constraints for better cross-database compatibility
- Implemented application-level cascade deletes:
  - Deleting a tag now removes associated transaction_tags
  - Deleting a tag set now removes all tags and their transaction_tags
  - Deleting a category now removes all tag sets, tags, and transaction_tags
  - Deleting a transaction now removes associated transaction_tags
- Matches pattern used throughout rest of application (no other migrations use foreign keys)

## [2.0.1] - 2026-02-03

### Fixed
- Primary key index name too long error during migration 001000022
- Shorten primary key names for tag_sets, tags, and transaction_tags tables to prevent MySQL 64-character limit error
- Critical fix for fresh installations that were failing during database setup

## [2.0.0] - 2026-02-02

### Added
- **Tag Sets feature for multi-dimensional transaction categorization (GitHub issue #13)**
  - Categories can have multiple tag sets (e.g., "Hobbies" → "Activity" tag set + "Equipment" tag set)
  - Each tag set contains multiple tags with customizable colors
  - Tags can be assigned to transactions for detailed organization and filtering
  - Tag management UI in category details page with compact design
  - Color-coded tag chips with visual distinction
  - Modal interface for adding tags with HTML5 color picker
  - Transaction filtering by tags (supports multiple tags with OR logic within tag sets, AND logic across tag sets)
  - Tag filter dropdown on reports page for filtering transactions by tags
  - Database tables: `budget_tag_sets`, `budget_tags`, `budget_transaction_tags`
  - RESTful API endpoints for tag set and tag CRUD operations
  - Auto-select first category when category page loads for better UX
  - Theme-aware color scheme using Nextcloud CSS variables
- **CSV import enhancements for better international bank support (GitHub issue #15)**
  - Auto-detection of CSV delimiters (comma, semicolon, tab)
  - User-selectable delimiter override when auto-detection fails
  - Dual-column amount mapping for files with separate income/expense columns
  - Support for files with "Deposits" and "Withdrawals" columns (common in European banks)
  - Intelligent amount parsing handles European number formats (1.234,56)
  - Auto-detection of income/expense column patterns (deposits, withdrawals, credits, debits)
  - Smart validation ensures either single amount OR dual columns selected, not both
  - CSV options panel (delimiter selector) shown only for CSV files
  - Delimiter flows through entire import pipeline (upload → preview → process)
  - Backend delimiter parameter support in ParserFactory, ImportService, and ImportController
  - TransactionNormalizer handles both single and dual-column amount approaches
  - Frontend validation prevents invalid mapping combinations
- Undo functionality on bills page to revert deletions
- Undo functionality on income page to revert deletions
- DKK (Danish Krone) currency support
- Semi-annually frequency option for recurring bills
- Expanded currency selection to 20 currencies with centralized Currency enum

### Changed
- **Major refactoring: Modularized frontend architecture (63% code reduction in main.js)**
  - Split monolithic main.js (~18,000 lines) into 14 feature-based modules in `src/modules/`
  - Created dedicated modules: AccountsModule, AuthModule, BillsModule, CategoriesModule, DashboardModule, ForecastModule, ImportModule, IncomeModule, PensionsModule, ReportsModule, RulesModule, SavingsModule, SharedExpensesModule, TagSetsModule, TransactionsModule
  - Extracted Router into separate `src/core/Router.js` class
  - Created shared utilities in `src/utils/`: api.js, dom.js, formatters.js, helpers.js, validators.js
  - Centralized dashboard widget configuration in `src/config/dashboardWidgets.js`
  - Improved maintainability, testability, and developer experience
  - No user-facing changes - purely internal architecture improvement

### Fixed
- Duplicate event listeners in forecast module causing memory leaks
- Bill editing persistence issues - edits now save correctly
- Pension modal bugs and added disclaimer notice for retirement projections
- Savings goals creation failing to save properly
- Savings goals completed count displaying incorrectly
- Bills page hero cards showing "no data" despite active bills
- Multiple UI bugs in tag sets modal and transaction modal
- Transaction table rendering issues after modularization
- Inline transaction editing not saving changes correctly
- Various functionality issues restored after modularization refactor

## [1.2.3] - 2026-01-24

### Fixed
- Remove vendor/tecnickcom/tcpdf/tools/.htaccess that was causing integrity check failures
- File was being blocked/removed by server security policies during installation
- Directory security is already handled by Nextcloud's web server configuration

## [1.2.2] - 2026-01-24

### Fixed
- Include hidden files (.htaccess) in package signature
- Fixes FILE_MISSING error for vendor/tecnickcom/tcpdf/tools/.htaccess

## [1.2.1] - 2026-01-24

### Fixed
- App package now includes all required files (lib/ and vendor/ directories) in code signature
- Fixes integrity check errors when installing from app store

## [1.2.0] - 2026-01-23

### Added
- Password protection feature for enhanced app security
  - Optional password required to access the budget app (secondary protection layer)
  - User-configurable password (minimum 6 characters) set via Settings > Security
  - Session management with configurable timeout (15/30/60 minutes of inactivity)
  - Auto-lock after inactivity period with activity monitoring on user interactions
  - Manual lock button in navigation when password protection is enabled
  - Failed attempt tracking: 5 failed attempts triggers 5-minute account lockout
  - Session tokens (64-character random tokens) stored securely in localStorage
  - Password hashing using bcrypt via PHP's `password_hash()` with `PASSWORD_DEFAULT`
  - Change password and disable protection options (requires current password verification)
  - Rate limiting on auth endpoints (5-10 requests per minute depending on endpoint)
  - Modal UI for password entry with error handling and validation
  - New database table `budget_auth` for password and session management
  - RESTful API endpoints: `/api/auth/status`, `/api/auth/setup`, `/api/auth/verify`, `/api/auth/lock`, `/api/auth/extend`, `/api/auth/disable`, `/api/auth/password`
- Factory reset feature to restore app to empty state
  - Deletes ALL user data (accounts, transactions, bills, categories, settings, pension data, shared expenses, etc.)
  - Preserves audit logs for compliance purposes
  - Danger Zone section in settings page with prominent warnings
  - Requires typing "DELETE" (case-sensitive) to confirm
  - Password confirmation required via Nextcloud's built-in security
  - Rate limited to 3 attempts per 5 minutes to prevent abuse
  - Database transaction ensures all-or-nothing deletion (rollback on error)
  - Gracefully handles missing database tables for features not yet used
  - Audit trail logged with counts of deleted items per entity type

### Fixed
- Dashboard crashing with "Cannot read properties of undefined (reading 'filter')" error
- `updateBudgetProgressWidget()` now validates categories parameter is an array before filtering
- Budget API response handling now properly handles null responses with fallback to empty categories array
- Password protection setup failing with "Entity which should be updated has no id" error
- Auth entity `id` property access level changed from protected to public (required by Nextcloud Entity framework)
- Database migration added to recreate `budget_auth` table with auto-increment `id` as primary key
- `user_id` changed from primary key to unique index for proper ORM compatibility
- CSV import failing with "Date is required" error on all rows
- Column mapping dropdowns sending array indices (0, 1, 2) instead of column names ("Date", "Amount", "Description") to backend
- Auto-detection of CSV columns not working after upload
- TransactionNormalizer now skips non-column mapping fields (boolean config flags) to prevent lookup errors
- PDF report exports appearing corrupted (TCPDF library not installed)
- ReportExporter falling back to JSON export when PDF format requested
- Application.php now loads composer autoloader to ensure TCPDF and other dependencies are available

## [1.1.0] - 2026-01-21

### Added
- Configurable dashboard layout with drag-and-drop tile reordering (GitHub issue #9)
- Lock/Unlock Dashboard toggle to enable/disable tile reordering
- Remove tiles by clicking X button (appears on hover when unlocked)
- Add hidden tiles back via "Add Tiles" dropdown menu
- Visual feedback: grab cursor, hover lift effect, drop indicators, and fade-in animations
- Dashboard customization works on desktop; touch devices show lock toggle only
- All dashboard layout changes persist automatically to backend
- Configurable transaction table columns - show/hide Date, Description, Vendor, Category, Amount, and Account columns
- Gear icon in transaction table header to access column visibility settings
- Column visibility preferences persist across sessions via settings API
- Vendor column added to transaction table with inline editing support
- 10 new dashboard tiles (Phase 1 - hidden by default, zero performance impact):
  - **Hero Tiles**: Savings Rate, Cash Flow, Budget Remaining, Budget Health
  - **Widget Tiles**: Top Spending Categories, Account Performance, Budget Breakdown, Savings Goals Summary, Payment Methods, Reconciliation Status
- All new tiles use existing data (no additional API calls required)
- New tiles available via "Add Tiles" dropdown for user opt-in
- 8 additional dashboard tiles with lazy loading (Phase 2 - fully implemented):
  - **Hero Tiles**: Uncategorized Count (shows count of uncategorized transactions), Low Balance Alert (alerts when accounts below threshold)
  - **Widget Tiles**: Monthly Comparison (current vs previous month table), Large Transactions (top 10 by amount), Weekly Spending, Unmatched Transfers, Category Trends, Bills Due Soon
- Lazy loading system: Phase 2+ tiles only fetch data when made visible by user
- Modified applyDashboardVisibility() to support async lazy loading
- All Phase 2 tiles hidden by default, minimal performance impact (load on-demand only)
- 8 advanced dashboard tiles with charts and complex calculations (Phase 3 - fully implemented):
  - **Hero Tiles**: Burn Rate (shows days until balance hits zero at current spend rate), Days Until Debt Free (estimated payoff timeline using avalanche strategy)
  - **Widget Tiles**: Cash Flow Forecast (90-day projected balance chart), Year-over-Year Comparison (annual spending comparison), Income Tracking (expected vs received income with progress bars), Recent Imports (last 3 file imports), Rule Effectiveness (auto-categorization statistics), Spending Velocity (current week vs average)
- Chart.js integration for Cash Flow Forecast and Year-over-Year Comparison widgets
- Chart instance management with proper cleanup when tiles are hidden
- All Phase 3 tiles hidden by default with lazy loading for optimal performance
- Quick Add Transaction widget for fast transaction entry directly from dashboard (Phase 4 - fully implemented):
  - Inline form with essential fields: Date, Account, Type, Amount, Description, and optional Category
  - Real-time validation with helpful error messages displayed inline
  - Automatic dropdown population for accounts and categories
  - Submit button to add transaction via `/api/transactions` POST endpoint
  - Clear button to reset form to default state
  - Success/error messages with auto-hide for success (3 seconds)
  - Auto-refresh of transactions and dashboard after successful add
  - Today's date auto-populated as default
  - Compact single-column layout optimized for dashboard widget display
- All 28 new dashboard tiles (8 hero + 20 widget) now complete and available via "Add Tiles" dropdown
- Completed 4-phase rollout: Phase 1 (10 tiles, existing data), Phase 2 (8 tiles, lazy loaded), Phase 3 (8 tiles, charts), Phase 4 (1 interactive tile)
- "Add Tiles" dropdown now organized by categories to reduce overwhelm:
  - Categories: Insights & Analytics, Budgeting, Forecasting, Transactions, Income, Debts, Goals, Bills, Alerts, Interactive
  - Each category shows as a collapsible section with header
  - Hero tiles display "Hero" badge to distinguish from regular widget tiles
  - Categories only appear if they contain hidden tiles

### Changed
- Removed redundant category dropdown and categorize button from bulk actions panel (use Edit Fields modal instead)
- Improved visibility of column configuration gear icon with grey background and white icon color

### Fixed
- Bulk edit modal appearing in top-left corner instead of centered on screen
- Category dropdown in inline edit was too narrow and cutting off category names
- Dashboard tile order not persisting after page refresh

## [1.0.34] - 2026-01-21

### Added
- Bulk actions for transactions page (GitHub issue #10)
- Bulk delete: Delete multiple transactions in a single API call
- Bulk reconcile: Mark multiple transactions as reconciled/unreconciled
- Bulk edit: Update category, vendor, reference, and notes for multiple transactions at once
- Three new API endpoints: `/api/transactions/bulk-delete`, `/api/transactions/bulk-reconcile`, `/api/transactions/bulk-edit`
- Bulk edit modal with form validation and theme-consistent styling
- "Mark Reconciled", "Mark Unreconciled", and "Edit Fields..." buttons to bulk actions toolbar
- Input validation and sanitization for all bulk operations
- Rate limiting on bulk endpoints (10 requests/minute)
- Success/failure counts in API responses with detailed error tracking

### Changed
- Bulk delete and bulk categorize now use dedicated bulk API endpoints instead of individual API calls for improved performance
- Bulk actions panel now uses theme-aware CSS variables (`var(--color-background-dark)`) instead of hardcoded light blue colors
- Bulk actions panel adapts to both light and dark themes automatically

## [1.0.33] - 2026-01-20

### Fixed
- Duplicate transaction detection completely broken during statement imports (GitHub issue #6)
- OFX FITID (bank transaction ID) was lost during transaction mapping, preventing bank-provided duplicate detection
- Import IDs used random file identifiers instead of content hashing, causing same transaction to generate different IDs
- Preview methods didn't generate import IDs before duplicate checking, so duplicates were never detected in preview
- Import preview showed no indication of which transactions were duplicates
- "Show duplicates" and "Show uncategorized" checkboxes had no effect on preview display
- Wrong checkbox ID used in JavaScript ('skip-duplicates' vs 'show-duplicates')
- Error status badges and balance amounts too dark to read (GitHub issue #8)
- Installation failure on PostgreSQL: "Column is type Bool and also NotNull, so it can not store false" (GitHub issue #5)
- Migration Version001000017 used `notnull => true` for boolean columns, violating Nextcloud's cross-database compatibility requirements
- Boolean columns `is_settled` and `apply_on_import` now correctly defined as nullable per Nextcloud standards

### Changed
- TransactionNormalizer now preserves OFX transaction 'id' field for duplicate detection
- Import ID generation changed from `fileId_index_hash` to content-based: `ofx_fitid_{id}` for OFX or `hash_{md5(date+amount+description+reference)}` for CSV/QIF
- Same transaction imported multiple times now generates same import ID, enabling proper duplicate detection
- Import preview now includes 'isDuplicate' flag on each transaction
- Duplicate transactions displayed with red "Duplicate" badge, new transactions with green "New" badge
- Duplicate transactions unchecked by default in preview to prevent accidental import
- "Show duplicates" and "Show uncategorized" checkboxes now filter preview table in real-time
- Preview counter updates to reflect filtered results
- Error status badges and balance amounts now use brighter colors for improved readability

## [1.0.32] - 2026-01-19

### Fixed
- Background job ArgumentCountError flooding logs: "Too few arguments to function BillReminderJob::__construct()"
- All background jobs (BillReminderJob, CleanupImportFilesJob, NetWorthSnapshotJob, CleanupAuditLogsJob) now use lazy dependency injection via Server::get()
- Removed manual background job service registrations that weren't used by Nextcloud's cron system

### Added
- SettingService to properly wrap SettingMapper following architectural patterns
- Convenient methods for user settings: get(), set(), getAll(), delete(), exists()

## [1.0.31] - 2026-01-19

### Fixed
- Account balances showing scientific notation (e.g., `9.9920072216264e-15`) due to floating-point precision errors
- Balance calculations now use BCMath for precise decimal arithmetic via MoneyCalculator
- TransactionService, NetWorthService, and DebtPayoffService now prevent precision loss during calculations
- Migration added to automatically clean up existing balances with precision errors

### Changed
- AccountMapper.updateBalance() now accepts both float and string parameters for better precision handling
- All balance arithmetic operations now use string-based BCMath calculations internally

## [1.0.30] - 2026-01-19

### Fixed
- Account numbers displaying as extremely long strings of asterisks when decryption fails
- Added error handling for encryption/decryption failures with proper logging
- Masking functions now detect failed decryption and display "[DECRYPTION FAILED]" message
- Backend now rejects masked values (containing asterisks) when updating accounts
- Prevents re-encryption of masked account numbers sent from frontend during balance updates
- Fixed reflection property sync issue where decrypted values weren't updating the raw property
- Account updates (e.g., balance changes) no longer corrupt encrypted account numbers

## [1.0.29] - 2026-01-18

### Fixed
- Transaction category changes no longer affect account balance (GitHub issue #3)
- Inline category editor now works properly on transactions page
- Fixed double debit bug when updating transaction categories

## [1.0.28] - 2026-01-18

### Fixed
- Fthaixed Version001000018 cleanup migration: getPrefix() error and NOT NULL boolean columns
- All migrations now use system config to get table prefix
- All boolean columns now nullable across all migrations

## [1.0.27] - 2026-01-18

### Fixed
- Database migration error: Boolean columns must be nullable to avoid DBAL compatibility issues
- Changed is_settled and apply_on_import columns from NOT NULL to nullable
- Fixes "cannot store false" error during migrations

## [1.0.26] - 2026-01-18

### Fixed
- Migration error "Call to undefined method OC\DB\ConnectionAdapter::getPrefix()"
- Now uses system config to retrieve table prefix instead of connection method

## [1.0.25] - 2026-01-18

### Fixed
- **FINAL FIX**: Migrations now drop entire tables before recreating them
- Prevents schema reconciliation errors by ensuring clean slate
- Works automatically through Nextcloud Apps UI
- Note: Shared expenses and recurring income data will be lost (features were non-functional anyway due to migration errors)

## [1.0.24] - 2026-01-18

### Fixed
- Cleanup migration that drops and recreates broken tables automatically
- Works through Nextcloud Apps UI - no manual database access required
- Migration 001000018 runs after problematic migrations to fix failed installations
- Users can now update through the UI and the app will self-heal

## [1.0.23] - 2026-01-18

### Fixed
- Database migration errors: Use raw SQL to drop broken columns from actual database
- PreSchemaChange now executes ALTER TABLE DROP COLUMN directly on database
- Ensures broken columns are removed before schema reconciliation begins

## [1.0.22] - 2026-01-18

### Fixed
- Database migration errors: Use preSchemaChange to drop broken columns before schema reconciliation
- Prevents "can not store false" errors by removing broken columns before Nextcloud compares schemas
- Final fix for users stuck on migration 001000015 errors

## [1.0.21] - 2026-01-18

### Fixed
- Database migration robustness: Migrations now detect and repair existing broken boolean columns
- Handles both fresh installs and repairing existing installations in same migration
- Critical fix for users stuck on migration errors from v1.0.18

## [1.0.20] - 2026-01-18

### Fixed
- Database migration error for existing installations: Recreate boolean columns with correct defaults
- Fixes columns is_settled, is_active, is_split, and apply_on_import that were created with incorrect defaults

## [1.0.19] - 2026-01-18

### Fixed
- Database migration error: Boolean column defaults must be integers (0/1) not boolean literals (false/true)
- Fixed migrations 001000011, 001000012, 001000015, and 001000016

## [1.0.18] - 2026-01-18

### Fixed
- Category spending API returning 412 error (missing route and CSRF token header)

## [1.0.17] - 2026-01-18

### Performance
- Categories page loads ~10x faster (fixed O(n²) tree building algorithm)
- Budget analysis uses single batch query instead of N+1 queries per category
- Category rendering pre-computes transaction counts (O(n) instead of O(n*m))
- Initial app load ~2-3x faster (parallel API requests for settings, accounts, categories)

## [1.0.16] - 2026-01-18

### Added
- Standalone Rules feature (decoupled from Import)
- Split and Share buttons on transaction list for quick access to category splitting and expense sharing
  - Rules now accessible from top-level navigation
  - Apply rules to existing transactions at any time
  - Preview rule matches before applying changes
  - Filter by account, date range, or uncategorized transactions only
  - Rules can set multiple fields: category, vendor, notes
  - Option to control whether rules apply during import
  - Compact table-based rules list matching transactions page style
  - Toggle switch to enable/disable rules directly from the table

### Changed
- Reorganized navigation menu into logical groups (Core Data, Budgeting, Goals, Analysis)
- Moved Import, Rules, and Settings to collapsible bottom section (Nextcloud style)
- Removed Import Rules tab from Import page (rules now managed from dedicated Rules page)
- Import wizard includes checkbox to optionally apply rules during import
- Renamed "Split Expenses" to "Shared Expenses" for clarity

### Fixed
- Budget alerts API returning 500 error (incorrect constant reference in TransactionSplitMapper)
- Add Rule button not working (duplicate HTML element IDs)
- Rules API endpoint URL mismatch causing HTTP 500 errors
- Checkbox styling in rule modal (oversized and misaligned)
- Edit/delete buttons invisible in rules table actions column
- Transaction edit/delete/split buttons not responding when clicking on icon
- Transaction updates not saving (magic method setters not being called)
- Category details panel not updating after renaming a category
- Budget page categories not loading on first visit (missing API token)
- Remaining amount text hard to read in dark mode (improved contrast)
- Progress column header misaligned with values on budget page
- Missing formatAccountType and closeModal methods causing JavaScript errors on shared expenses page
- Settlement form not submitting (event handler not attached)
- Share expense modal not loading contacts when accessed from transactions page
- Split modal buttons (Save Splits, Unsplit, Add Split) not responding to clicks
- Split transactions not displaying split indicator in transaction list (isSplit field missing from API)
- TransactionSplit entity causing PHP 8 typed property initialization error

## [1.0.15] - 2026-01-17

### Added
- Split expenses / shared budgeting feature
  - Add contacts to share expenses with (roommates, partners, friends)
  - Track who owes whom with real-time balance updates
  - Split transactions 50/50 or with custom amounts
  - Record settlement payments when debts are paid
  - View detailed history of shared expenses per contact
  - See total owed and owing summary cards
  - Navigate to dedicated Split Expenses section

### Fixed
- Database migration error "Primary index name too long" on recurring_income table
- Account form defaulting to USD instead of user's configured default currency
- Data export downloading with `.zip_` extension instead of `.zip`

## [1.0.14] - 2026-01-17

### Added
- Year-over-Year comparison reports
  - Compare spending across multiple years side-by-side
  - Full year comparison with income, expenses, and savings
  - Same month comparison to see how this month stacks up historically
  - Category spending comparison showing trends by category
  - Visual charts for monthly trends across years
  - Percentage change indicators for quick analysis

## [1.0.13] - 2026-01-17

### Added
- Debt payoff planner with avalanche and snowball strategies
  - View all debt accounts (credit cards, loans, mortgages, lines of credit)
  - Calculate payoff timeline based on strategy and extra payments
  - Compare avalanche (highest interest first) vs snowball (smallest balance first)
  - See total interest paid and debt-free date
  - Set minimum payments on liability accounts
  - Dashboard card showing debt summary when debts exist
  - Navigate to dedicated Debt Payoff section

## [1.0.12] - 2026-01-17

### Added
- Bill reminder notifications
  - Set reminders for recurring bills (on due date, 1-14 days before)
  - Receive Nextcloud notifications when bills are due soon
  - Background job checks every 6 hours for upcoming bills
  - One reminder per billing period (avoids duplicate notifications)
  - Overdue bill notifications for missed due dates

## [1.0.11] - 2026-01-17

### Added
- Budget alerts dashboard widget
  - Automatically shows when categories are approaching (80%) or exceeding (100%) their budgets
  - Visual progress bars with warning (yellow) and danger (red) states
  - Shows spent amount vs budget amount for each category
  - Supports all budget periods: weekly, monthly, quarterly, yearly
  - Includes split transaction amounts in budget calculations
  - Card only appears when there are active alerts

## [1.0.10] - 2026-01-17

### Added
- Split transaction feature for allocating transactions across multiple categories
  - Split a single transaction into multiple category allocations
  - Each split can have its own amount and optional description
  - Real-time validation ensures splits sum to transaction total
  - Unsplit transactions to revert to single-category assignment
  - Split indicator badge shown in transaction table for split transactions
  - Minimum 2 splits required for a valid split transaction

## [1.0.9] - 2026-01-17

### Added
- Recurring income tracking feature
  - Track expected income sources (salary, dividends, rental income, etc.)
  - Set frequency (weekly, monthly, quarterly, yearly) and expected day
  - Source field to track who pays the income
  - Link income to categories and accounts
  - Auto-detect pattern for matching transactions
  - Mark income as received to advance to next expected date
  - Summary cards showing expected/received this month and monthly total
  - Filter tabs for All/Expected Soon/Received
  - New "Income" section in navigation

## [1.0.8] - 2026-01-17

### Added
- Net worth history tracking with dashboard chart
  - Daily automatic snapshots via background job
  - Manual snapshot recording option
  - Track total assets, liabilities, and net worth over time
  - Interactive chart with 30-day, 90-day, and 1-year views
  - Shows net worth trend with assets/liabilities reference lines

## [1.0.7] - 2026-01-16

### Added
- Pension tracker for retirement planning
  - Track multiple pension accounts (workplace, personal, SIPP, defined benefit, state)
  - Balance history tracking via manual snapshots
  - One-off contribution tracking with notes
  - Per-pension settings: growth rate, retirement age, currency
  - Projections showing pot value at retirement using compound interest formula
  - Combined projection across all pensions
  - Dashboard card showing total pension worth or projected income
  - Separate "Pensions" section in navigation
- Pension types with different display logic:
  - DC pensions (workplace, personal, SIPP): show pot value with growth projections
  - DB pensions: show annual income at retirement with optional transfer value
  - State pension: show annual amount

## [1.0.6] - 2026-01-15

### Added
- Transaction matching for transfer detection between accounts
- Automatic detection of potential transfer matches (same amount, opposite type, within 3 days)
- Link/unlink transactions as transfer pairs
- Visual indicator for linked transactions in transaction list
- Bulk "Match All" feature for batch transaction matching
  - Auto-links transactions with exactly one match
  - Manual review modal for transactions with multiple potential matches
  - Undo option for auto-matched pairs
- Pagination controls at bottom of transaction table for easier navigation

### Changed
- App icon updated to piggy bank design for better theme compatibility

### Fixed
- PHP 8 deprecation warning: optional parameter declared before required parameters in ReportService
- Transaction page pagination not loading subsequent pages (page parameter was missing from API requests)
- Category creation failing with "updatedAt is not a valid attribute" error (added missing column)

## [1.0.5] - 2026-01-14

### Fixed
- Removed deprecated app.php (IBootstrap handles all bootstrapping)
- Boolean columns made nullable to avoid DBAL compatibility issues across databases

## [1.0.3] - 2026-01-13

### Fixed
- Database index naming collision that prevented installation
- Boolean column default values incompatible with Nextcloud DBAL

## [1.0.0] - 2026-01-13

### Added
- Multi-account management with support for multiple currencies
- Transaction tracking with advanced filtering and search
- Bank statement import (CSV, OFX, QIF formats)
- Automatic vendor matching during import
- Custom import rules for auto-categorization
- Hierarchical categories with drag-and-drop reordering
- Balance forecasting with trend analysis and scenario modeling
- Recurring bill detection and due date monitoring
- Savings goals with progress tracking and achievement forecasting
- Reports and charts for spending patterns, income, and cash flow
- Full data export/import for instance migration
- Audit logging for all financial actions
