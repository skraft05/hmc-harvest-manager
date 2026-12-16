import { bindRoute } from '../../server.mjs'

const route = bindRoute('/api/license/refresh')

export default route
export { route as POST }
