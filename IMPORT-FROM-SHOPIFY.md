# Import products from a Shopify export

0. Copy ALL files of this zip into your project (src/lib/importRows.ts is included on purpose: the import dialog needs this exact version).
1. Shopify admin > Products > Export > "All products" > "CSV for Excel, Numbers, or other spreadsheet programs" > Export. Download the file.
2. In the billing app: Products > Import CSV > choose that file. The app recognises it and converts it.
3. Read the green/red summary. Rows with problems are listed with their row number IN YOUR SHOPIFY FILE. Fix them in the file or in Shopify, then choose the file again.
4. Press Import. Keep the page open until it says how many items were imported.

How the columns are used
- Title = product name, Vendor = brand, Type (or the last part of Product Category) = category.
- Option values named Size / Colour go to Size / Colour. Other options (Style, Material...) are added to Colour so each variant stays unique.
- Variant SKU = SKU (required). The barcode is set to the SKU.
- Variant Price = selling price. MRP = Compare At Price if it is higher, otherwise the price.
- Cost per item = purchase cost (owner only). GST = automatic by the garment price slab.
- Draft and Archived products are skipped unless you tick the box.
- Picture-only rows are skipped. Variants without a SKU are reported as problems.
- Shopify's export has no stock numbers, so stock starts at 0.

IMPORTANT: add the opening stock in the app (Products > Stock) BEFORE you switch on Shopify stock sync.
Otherwise the app will send "0 in stock" to Shopify for these items.
Items whose SKU already exists in the app are not changed: they are listed as "SKU ... already used".
