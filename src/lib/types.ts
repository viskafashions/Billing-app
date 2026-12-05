export type ProductInfo = {
  id: string
  name: string
  brand: string | null
  category: string | null
  hsn_code: string | null
  gst_rate: number | null // null = automatic garment slab
}

export type Variant = {
  id: string
  product_id: string
  size: string
  colour: string
  sku: string
  barcode: string
  mrp_paise: number
  selling_price_paise: number
  stock: number
  reserved: number // held for online orders
  low_stock_level: number
  active: boolean
  is_service?: boolean // a service (stitching etc.): no stock, price can change on the bill
  products: ProductInfo
}
