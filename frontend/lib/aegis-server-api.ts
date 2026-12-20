import "server-only"

import { createAegisApi } from "@/lib/aegis-api"
import { backend } from "@/lib/server-api"

export const serverAegisApi = createAegisApi(backend)
